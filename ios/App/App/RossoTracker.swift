import Capacitor
import CoreLocation
import Security
import UIKit

/// Watches the workshop bubble whether or not the app is open.
///
/// Outside, only the system's own region monitoring runs, which costs almost no battery and
/// can start the app again after a restart. Inside, low-power location stays on so the phone
/// can report every few minutes. Nothing about where someone is outside ever leaves the phone.
final class Tracker: NSObject, CLLocationManagerDelegate {
    static let shared = Tracker()
    static let changed = Notification.Name("RossoTrackerChanged")

    struct Config: Codable, Equatable {
        var apiBase: String
        var lat: Double
        var lng: Double
        var radiusM: Double
        var heartbeatMin: Double
    }

    private struct Signal: Codable {
        var at: Double
        var kind: String
        var lat: Double?
        var lng: Double?
        var accuracy: Double?
        var battery: Double?
        var detail: String?
    }

    private let manager = CLLocationManager()
    private let store = UserDefaults.standard
    private var config: Config?
    private var queue: [Signal] = []
    private var timer: Timer?
    private var continuous = false
    private var sending = false
    private var outSince: Date?
    private var systemSaysOut = false
    private var keepAliveUntil = Date.distantPast
    private var lastFix = Date.distantPast

    private(set) var inside: Bool? {
        didSet {
            store.set(inside.map { $0 ? "in" : "out" }, forKey: "rosso.inside")
            if oldValue != inside { announce() }
        }
    }
    private var lastQueued: Date {
        get { store.object(forKey: "rosso.lastQueued") as? Date ?? .distantPast }
        set { store.set(newValue, forKey: "rosso.lastQueued") }
    }
    private var blocked: String? {
        get { store.string(forKey: "rosso.blocked") }
        set { store.set(newValue, forKey: "rosso.blocked") }
    }

    var queued: Int { queue.count }
    var running: Bool { config != nil && Keychain.token != nil }
    var permission: CLAuthorizationStatus { manager.authorizationStatus }
    var precise: Bool { manager.accuracyAuthorization == .fullAccuracy }

    override private init() {
        super.init()
        config = store.data(forKey: "rosso.config").flatMap { try? JSONDecoder().decode(Config.self, from: $0) }
        queue = store.data(forKey: "rosso.queue").flatMap { try? JSONDecoder().decode([Signal].self, from: $0) } ?? []
        switch store.string(forKey: "rosso.inside") {
        case "in": inside = true
        case "out": inside = false
        default: inside = nil
        }
        UIDevice.current.isBatteryMonitoringEnabled = true
        manager.delegate = self
        manager.pausesLocationUpdatesAutomatically = false
        manager.activityType = .other
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    }

    // MARK: Starting and stopping

    /// Called at every launch, including the silent ones iOS makes when someone crosses the bubble.
    func resume() {
        if running { begin() }
    }

    func start(_ new: Config) {
        let moved = config.map { $0.lat != new.lat || $0.lng != new.lng || $0.radiusM != new.radiusM } ?? true
        save(new)
        if moved { inside = nil }
        begin()
    }

    func stop() {
        config = nil
        queue = []
        for key in ["config", "queue", "inside", "lastQueued", "blocked"] { store.removeObject(forKey: "rosso.\(key)") }
        inside = nil
        for region in manager.monitoredRegions { manager.stopMonitoring(for: region) }
        manager.stopMonitoringSignificantLocationChanges()
        setContinuous(false)
        announce()
    }

    private func save(_ new: Config) {
        config = new
        store.set(try? JSONEncoder().encode(new), forKey: "rosso.config")
    }

    private func begin() {
        guard let config, permission != .notDetermined, onAnswer == nil else { return }
        if let problem = whyBlocked() {
            setContinuous(false)
            if blocked != problem {
                blocked = problem
                inside = nil
                enqueue(Signal(at: ms(Date()), kind: "blocked", detail: problem))
            } else {
                flush()
            }
            return
        }
        blocked = nil

        // The system region only wakes the app; the decision is made from a real position.
        let region = CLCircularRegion(
            center: CLLocationCoordinate2D(latitude: config.lat, longitude: config.lng),
            radius: max(config.radiusM, 100), identifier: "rosso")
        for old in manager.monitoredRegions where (old as? CLCircularRegion).map({ !same($0, region) }) ?? true {
            manager.stopMonitoring(for: old)
        }
        if CLLocationManager.isMonitoringAvailable(for: CLCircularRegion.self) { manager.startMonitoring(for: region) }
        manager.startMonitoringSignificantLocationChanges()
        setContinuous(true)
        flush()
    }

    private func same(_ a: CLCircularRegion, _ b: CLCircularRegion) -> Bool {
        a.center.latitude == b.center.latitude && a.center.longitude == b.center.longitude && a.radius == b.radius
    }

    private func whyBlocked() -> String? {
        switch permission {
        case .denied, .restricted: return "permission"
        // Enough while the app is on screen, but it would miss tomorrow's arrival without a word.
        case .authorizedWhenInUse: return "whileUsing"
        default: return precise ? nil : "imprecise"
        }
    }

    private func setContinuous(_ on: Bool) {
        guard on != continuous else { return }
        continuous = on
        if on {
            manager.allowsBackgroundLocationUpdates = true
            manager.startUpdatingLocation()
            timer = Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { [weak self] _ in self?.tick() }
        } else {
            manager.stopUpdatingLocation()
            timer?.invalidate()
            timer = nil
        }
    }

    /// While location is on the app is never suspended, so this keeps time even when the phone lies still.
    private func tick() {
        if !queue.isEmpty { flush() }
        if inside == false && outSince == nil && (queue.isEmpty || Date() > keepAliveUntil) {
            setContinuous(false)
        } else if due || Date().timeIntervalSince(lastFix) > 120 {
            // A phone lying still gets no new positions. Restarting asks for a fresh one.
            manager.stopUpdatingLocation()
            manager.startUpdatingLocation()
        }
    }

    private var due: Bool {
        let gap = inside == false ? 6 * 3600 : (config?.heartbeatMin ?? 5) * 60
        return Date().timeIntervalSince(lastQueued) >= gap - 5
    }

    // MARK: Deciding

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        // A position can still arrive after the permission was lowered. It must not check anyone in.
        guard let config, whyBlocked() == nil, let fix = locations.last, fix.horizontalAccuracy >= 0,
              abs(fix.timestamp.timeIntervalSinceNow) < 60 else { return }
        lastFix = Date()
        #if !targetEnvironment(simulator)
        if fix.sourceInformation?.isSimulatedBySoftware == true {
            if blocked != "mock" {
                blocked = "mock"
                inside = nil
                enqueue(Signal(at: ms(Date()), kind: "blocked", detail: "mock"))
            }
            return
        }
        #endif
        blocked = nil

        let distance = fix.distance(from: CLLocation(latitude: config.lat, longitude: config.lng))
        switch Self.classify(distance: distance, accuracy: fix.horizontalAccuracy, radius: config.radiusM) {
        case "in":
            outSince = nil
            systemSaysOut = false
            sharpen(false)
            let arrived = inside != true
            inside = true
            setContinuous(true)
            if arrived || due {
                enqueue(Signal(
                    at: ms(fix.timestamp), kind: "in", lat: fix.coordinate.latitude, lng: fix.coordinate.longitude,
                    accuracy: fix.horizontalAccuracy, battery: battery))
            }
        case "out":
            if inside == true {
                // One stray position must not end a shift: ask again, sharper, for half a minute.
                let since = outSince ?? fix.timestamp
                outSince = since
                sharpen(true)
                if fix.timestamp.timeIntervalSince(since) >= 30 { leave(at: since) }
            } else if inside == nil || due {
                leave(at: fix.timestamp)
            } else if queue.isEmpty {
                setContinuous(false)
            }
        default:
            sharpen(true)
            if systemSaysOut, inside == true, let since = outSince, fix.timestamp.timeIntervalSince(since) >= 60 {
                leave(at: since)
            } else if inside == true && due {
                enqueue(Signal(at: ms(fix.timestamp), kind: "unsure", accuracy: fix.horizontalAccuracy, battery: battery))
            }
        }
    }

    /// Keep in step with classify() in src/shared/geo.ts.
    static func classify(distance: Double, accuracy: Double, radius: Double) -> String {
        if distance - accuracy > radius { return "out" }
        if accuracy > 150 { return "unsure" }
        return distance <= radius ? "in" : "unsure"
    }

    private func leave(at when: Date) {
        outSince = nil
        systemSaysOut = false
        inside = false
        sharpen(false)
        // Stay awake a little longer if the message has not gone out yet.
        keepAliveUntil = Date().addingTimeInterval(600)
        enqueue(Signal(at: ms(when), kind: "out", battery: battery))
    }

    private func sharpen(_ on: Bool) {
        let want = on ? kCLLocationAccuracyBest : kCLLocationAccuracyHundredMeters
        if manager.desiredAccuracy != want { manager.desiredAccuracy = want }
    }

    func locationManager(_ manager: CLLocationManager, didEnterRegion region: CLRegion) {
        systemSaysOut = false
        if running && whyBlocked() == nil { setContinuous(true) }
    }

    func locationManager(_ manager: CLLocationManager, didExitRegion region: CLRegion) {
        guard running, whyBlocked() == nil else { return }
        if inside == true {
            systemSaysOut = true
            outSince = outSince ?? Date()
        }
        setContinuous(true)
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {}
    func locationManager(_ manager: CLLocationManager, monitoringDidFailFor region: CLRegion?, withError error: Error) {}

    // MARK: Permission

    private var onAnswer: (() -> Void)?
    private var askedForAlways = false

    func askPermission(_ done: @escaping () -> Void) {
        guard permission == .notDetermined else { return done() }
        onAnswer = done
        askedForAlways = false
        manager.requestWhenInUseAuthorization()
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if onAnswer != nil {
            switch permission {
            case .notDetermined: return
            case .authorizedWhenInUse where !askedForAlways:
                askedForAlways = true
                manager.requestAlwaysAuthorization()
                // iOS says nothing if the person keeps "While Using", so watch for its alert closing.
                NotificationCenter.default.addObserver(self, selector: #selector(alertClosed), name: UIApplication.didBecomeActiveNotification, object: nil)
            default: answered()
            }
        }
        if running { begin() }
        announce()
    }

    @objc private func alertClosed() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in self?.answered() }
    }

    private func answered() {
        NotificationCenter.default.removeObserver(self, name: UIApplication.didBecomeActiveNotification, object: nil)
        let done = onAnswer
        onAnswer = nil
        if running { begin() }
        done?()
    }

    // MARK: Sending

    private func enqueue(_ signal: Signal) {
        lastQueued = Date()
        queue.append(signal)
        // About ten days of reports; the server only accepts the last seven.
        if queue.count > 3000 { queue.removeFirst(queue.count - 3000) }
        saveQueue()
        flush()
    }

    private func saveQueue() {
        store.set(try? JSONEncoder().encode(queue), forKey: "rosso.queue")
        announce()
    }

    private struct Batch: Encodable { var sentAt: Double; var signals: [Signal] }
    private struct Reply: Decodable {
        struct Place: Decodable { var lat: Double; var lng: Double; var radiusM: Double }
        var place: Place
        var heartbeatMin: Double
    }

    private func flush() {
        guard !sending, !queue.isEmpty, let config, let token = Keychain.token,
              let url = URL(string: config.apiBase + "/api/signals") else { return }
        sending = true
        let batch = Array(queue.prefix(200))
        var request = URLRequest(url: url, timeoutInterval: 20)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.httpBody = try? JSONEncoder().encode(Batch(sentAt: ms(Date()), signals: batch))

        var task = UIBackgroundTaskIdentifier.invalid
        let finish = { if task != .invalid { UIApplication.shared.endBackgroundTask(task); task = .invalid } }
        task = UIApplication.shared.beginBackgroundTask(expirationHandler: finish)

        URLSession.shared.dataTask(with: request) { [weak self] data, response, _ in
            DispatchQueue.main.async {
                defer { finish() }
                guard let self else { return }
                self.sending = false
                let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                if status == 401 {
                    // This phone was signed out: a new phone took over, or the person was turned off.
                    Keychain.token = nil
                    self.stop()
                    return
                }
                // Anything the server understood and refused would be refused again, so let it go.
                guard (200..<300).contains(status) || status == 400 || status == 403 else { return }
                self.queue.removeFirst(min(batch.count, self.queue.count))
                self.saveQueue()
                if let data, let reply = try? JSONDecoder().decode(Reply.self, from: data) { self.follow(reply) }
                self.flush()
            }
        }.resume()
    }

    /// The bubble can be moved while phones are out; each report brings back the current one.
    private func follow(_ reply: Reply) {
        guard var next = config else { return }
        next.lat = reply.place.lat
        next.lng = reply.place.lng
        next.radiusM = reply.place.radiusM
        next.heartbeatMin = reply.heartbeatMin
        if next != config { start(next) }
    }

    private var battery: Double? {
        let level = UIDevice.current.batteryLevel
        return level < 0 ? nil : Double((level * 100).rounded())
    }
    private func ms(_ date: Date) -> Double { (date.timeIntervalSince1970 * 1000).rounded() }
    private func announce() { NotificationCenter.default.post(name: Self.changed, object: nil) }
}

/// The sign-in lives in the Keychain, readable in the background once the phone has been
/// unlocked after a restart, and never copied to another phone.
enum Keychain {
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "com.rossoautoservice.attendance",
        kSecAttrAccount as String: "token",
    ]
    static var token: String? {
        get {
            var q = query
            q[kSecReturnData as String] = true
            var out: AnyObject?
            guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
            return String(data: data, encoding: .utf8)
        }
        set {
            SecItemDelete(query as CFDictionary)
            guard let data = newValue?.data(using: .utf8) else { return }
            var q = query
            q[kSecValueData as String] = data
            q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            SecItemAdd(q as CFDictionary, nil)
        }
    }
}

@objc(RossoTrackerPlugin)
final class RossoTrackerPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "RossoTrackerPlugin"
    let jsName = "RossoTracker"
    let pluginMethods: [CAPPluginMethod] = ["getToken", "setToken", "start", "stop", "status", "askPermission", "askBattery", "openSettings"]
        .map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    override func load() {
        NotificationCenter.default.addObserver(forName: Tracker.changed, object: nil, queue: .main) { [weak self] _ in
            self?.notifyListeners("change", data: [:])
        }
    }

    @objc func getToken(_ call: CAPPluginCall) {
        call.resolve(["token": Keychain.token as Any? ?? NSNull()])
    }
    @objc func setToken(_ call: CAPPluginCall) {
        Keychain.token = call.getString("token")
        call.resolve()
    }
    @objc func start(_ call: CAPPluginCall) {
        guard let apiBase = call.getString("apiBase"), let lat = call.getDouble("lat"), let lng = call.getDouble("lng"),
              let radius = call.getDouble("radiusM"), let beat = call.getDouble("heartbeatMin") else { return call.reject("Missing settings") }
        DispatchQueue.main.async {
            Tracker.shared.start(.init(apiBase: apiBase, lat: lat, lng: lng, radiusM: radius, heartbeatMin: beat))
            call.resolve()
        }
    }
    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async { Tracker.shared.stop(); call.resolve() }
    }
    @objc func status(_ call: CAPPluginCall) {
        DispatchQueue.main.async { call.resolve(self.current()) }
    }
    @objc func askPermission(_ call: CAPPluginCall) {
        DispatchQueue.main.async { Tracker.shared.askPermission { call.resolve(self.current()) } }
    }
    @objc func askBattery(_ call: CAPPluginCall) { openSettings(call) }
    @objc func openSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
            call.resolve()
        }
    }

    private func current() -> [String: Any] {
        let t = Tracker.shared
        let permission = switch t.permission {
        case .authorizedAlways: "always"
        case .authorizedWhenInUse: "whileUsing"
        case .notDetermined: "notAsked"
        default: "denied"
        }
        return [
            "permission": permission, "precise": t.precise, "running": t.running,
            "inside": t.inside as Any? ?? NSNull(), "queued": t.queued,
            // With Background App Refresh off, iOS will not wake the app at the bubble.
            "batteryLimited": UIApplication.shared.backgroundRefreshStatus != .available,
        ]
    }
}

final class RossoViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(RossoTrackerPlugin())
    }
}
