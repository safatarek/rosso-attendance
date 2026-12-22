package com.rossoautoservice.attendance;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.location.Location;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;
import androidx.core.content.ContextCompat;
import com.google.android.gms.common.ConnectionResult;
import com.google.android.gms.common.GoogleApiAvailability;
import com.google.android.gms.location.Geofence;
import com.google.android.gms.location.GeofencingEvent;
import com.google.android.gms.location.GeofencingRequest;
import com.google.android.gms.location.LocationServices;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Scanner;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Decides inside or outside, keeps signals until they are delivered, and sends them.
 *
 * On phones where Google services watch the bubble, TrackerService runs only at work. Where they
 * cannot (newer Huawei phones, or "Location Accuracy" turned off) nothing would wake the app, so
 * there the service stays on all day.
 */
final class TrackerCore {

    static final String TAG = "Rosso";
    private static final int MAX_QUEUE = 3000;
    private static TrackerCore instance;

    static synchronized TrackerCore get(Context c) {
        if (instance == null) instance = new TrackerCore(c.getApplicationContext());
        return instance;
    }

    private final Context app;
    private final SharedPreferences store;
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private Runnable onChange = () -> {};
    /** True only once the system has agreed to wake us at the bubble's edge. */
    private volatile boolean watched = false;

    private TrackerCore(Context app) {
        this.app = app;
        // Left out of backups (see no_backup.xml), so a sign-in never moves to another phone.
        this.store = app.getSharedPreferences("tracker", Context.MODE_PRIVATE);
    }

    // ---------- what is stored ----------

    String token() { return store.getString("token", null); }
    void setToken(String t) { store.edit().putString("token", t).apply(); }
    boolean running() { return token() != null && store.contains("apiBase"); }
    String title() { return store.getString("title", "Rosso"); }
    String text() { return store.getString("text", ""); }
    long heartbeatMs() { return (long) (store.getFloat("heartbeatMin", 5) * 60_000); }
    float radius() { return store.getFloat("radiusM", 120); }
    /** "in", "out", or null while not known. */
    String state() { return store.getString("state", null); }
    boolean watched() { return watched && hasBackground(); }
    /** When the phone first looked outside, or 0. Kept on disk because the app may be closed in between. */
    private long outSince() { return store.getLong("outSince", 0); }
    private void setOutSince(long at) { if (at != outSince()) store.edit().putLong("outSince", at).apply(); }
    boolean deciding() { return outSince() != 0 || state() == null; }
    void listen(Runnable r) { onChange = r; }

    private double coordinate(String key) { return Double.longBitsToDouble(store.getLong(key, 0)); }

    private void setState(String s) {
        store.edit().putString("state", s).apply();
        announce();
    }

    private void announce() { main.post(onChange); }

    private synchronized JSONArray queue() {
        try {
            return new JSONArray(store.getString("queue", "[]"));
        } catch (JSONException e) {
            return new JSONArray();
        }
    }
    int queued() { return queue().length(); }

    // ---------- starting and stopping ----------

    void start(String apiBase, double lat, double lng, float radius, float heartbeatMin, String title, String text) {
        boolean moved = !store.contains("apiBase") || coordinate("lat") != lat || coordinate("lng") != lng || radius() != radius;
        SharedPreferences.Editor e = store.edit()
            .putString("apiBase", apiBase)
            .putLong("lat", Double.doubleToRawLongBits(lat)).putLong("lng", Double.doubleToRawLongBits(lng))
            .putFloat("radiusM", radius).putFloat("heartbeatMin", heartbeatMin);
        if (title != null) e.putString("title", title).putString("text", text);
        if (moved) e.remove("state");
        e.apply();
        begin();
    }

    void stop() {
        String keep = token();
        store.edit().clear().putString("token", keep).apply();
        lastInside = null;
        clearAlarm();
        TrackerCheck.cancel(app);
        watched = false;
        if (hasGoogle()) LocationServices.getGeofencingClient(app).removeGeofences(crossing());
        app.stopService(new Intent(app, TrackerService.class));
        announce();
    }

    /** Safe to call at any time: from the app, after a restart, or after an update. */
    void begin() {
        if (!running()) return;
        String problem = blockedBy();
        if (problem != null) {
            if (granted(Manifest.permission.ACCESS_COARSE_LOCATION) || store.contains("askedLocation")) block(problem);
            wake(); // only the location switch is off: stay ready for it to come back on
            return;
        }
        store.edit().remove("blocked").apply();
        watchBubble();
        TrackerCheck.schedule(app);
        if ("in".equals(state())) setAlarm(); // a restart clears alarms
        wake();
        flush();
    }

    /** Runs the service, which finds out where the phone is and stops itself again if it is away. */
    void wake() {
        if (!running() || !permitted()) return;
        try {
            ContextCompat.startForegroundService(app, new Intent(app, TrackerService.class));
        } catch (IllegalStateException e) {
            // Android refuses this from the background in a few states; the next crossing tries again.
            Log.w(TAG, "The system would not start tracking now", e);
        }
    }

    boolean granted(String permission) {
        return ContextCompat.checkSelfPermission(app, permission) == PackageManager.PERMISSION_GRANTED;
    }
    boolean permitted() { return precise() && hasBackground(); }
    boolean precise() { return granted(Manifest.permission.ACCESS_FINE_LOCATION); }
    boolean hasBackground() {
        return Build.VERSION.SDK_INT < 29 ? precise() : granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION);
    }
    boolean hasGoogle() {
        return GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(app) == ConnectionResult.SUCCESS;
    }
    private String blockedBy() {
        if (!granted(Manifest.permission.ACCESS_COARSE_LOCATION)) return "permission";
        if (!precise()) return "imprecise";
        // Enough while the app is on screen, but it would miss tomorrow's arrival without a word.
        if (!hasBackground()) return "whileUsing";
        android.location.LocationManager lm = app.getSystemService(android.location.LocationManager.class);
        return (Build.VERSION.SDK_INT < 28 || lm.isLocationEnabled()) ? null : "permission";
    }

    void checkBlocked() {
        String why = blockedBy();
        if (why == null) return;
        watched = false; // the system stops watching whenever location goes off
        block(why);
    }

    private void block(String why) {
        if (why.equals(store.getString("blocked", null))) return;
        store.edit().putString("blocked", why).remove("state").apply();
        add("blocked", System.currentTimeMillis(), null, why);
        announce();
    }

    private PendingIntent crossing() {
        Intent i = new Intent(app, Wakeups.class).setAction("com.rossoautoservice.CROSSED");
        // The system adds the crossing to this intent, so it has to be changeable.
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
        return PendingIntent.getBroadcast(app, 1, i, flags);
    }

    @SuppressLint("MissingPermission")
    private void watchBubble() {
        if (!hasGoogle()) return;
        Geofence bubble = new Geofence.Builder()
            .setRequestId("rosso")
            // Only a wake-up call, so a little wider than the bubble; the decision uses a real position.
            .setCircularRegion(coordinate("lat"), coordinate("lng"), Math.max(radius(), 150))
            .setExpirationDuration(Geofence.NEVER_EXPIRE)
            .setNotificationResponsiveness(30_000)
            .setTransitionTypes(Geofence.GEOFENCE_TRANSITION_ENTER | Geofence.GEOFENCE_TRANSITION_EXIT)
            .build();
        LocationServices.getGeofencingClient(app)
            .addGeofences(new GeofencingRequest.Builder().setInitialTrigger(0).addGeofence(bubble).build(), crossing())
            .addOnSuccessListener(x -> watched = true)
            .addOnFailureListener(e -> {
                watched = false;
                Log.w(TAG, "The system would not watch the bubble, so the service stays on: " + e.getMessage());
            });
    }

    // ---------- deciding ----------

    /** Keep in step with classify() in src/shared/geo.ts. */
    static String classify(float distance, float accuracy, float radius) {
        if (distance - accuracy > radius) return "out";
        if (accuracy > 150) return "unsure";
        return distance <= radius ? "in" : "unsure";
    }

    String where(Location fix) {
        float[] metres = new float[1];
        Location.distanceBetween(fix.getLatitude(), fix.getLongitude(), coordinate("lat"), coordinate("lng"), metres);
        return classify(metres[0], fix.getAccuracy(), radius());
    }

    void onFix(Location fix) {
        String why = blockedBy();
        if (why != null) {
            block(why);
            return;
        }
        boolean fake = Build.VERSION.SDK_INT >= 31 ? fix.isMock() : fix.isFromMockProvider();
        if (fake && !BuildConfig.DEBUG) {
            block("mock");
            return;
        }
        if (store.contains("blocked")) store.edit().remove("blocked").apply();
        long now = System.currentTimeMillis();
        boolean wasIn = "in".equals(state());
        switch (where(fix)) {
            case "in":
                setOutSince(0);
                remember(fix);
                if (!wasIn) {
                    setState("in");
                    setAlarm();
                }
                if (!wasIn || due(now)) add("in", now, fix, null);
                break;
            case "out":
                if (wasIn) {
                    // One stray position must not end a shift: it has to hold for half a minute.
                    if (outSince() == 0) setOutSince(now);
                    if (now - outSince() >= 30_000) leave(outSince());
                } else if (state() == null || due(now)) leave(now);
                break;
            default:
                if (wasIn && due(now)) add("unsure", now, null, null);
        }
    }

    private Location lastInside;

    private void remember(Location fix) {
        lastInside = fix;
        store.edit().putLong("insideLat", Double.doubleToRawLongBits(fix.getLatitude()))
            .putLong("insideLng", Double.doubleToRawLongBits(fix.getLongitude()))
            .putFloat("insideAccuracy", fix.getAccuracy()).apply();
    }

    private Location lastInside() {
        if (lastInside == null && store.contains("insideLat")) {
            lastInside = new Location("rosso");
            lastInside.setLatitude(coordinate("insideLat"));
            lastInside.setLongitude(coordinate("insideLng"));
            lastInside.setAccuracy(store.getFloat("insideAccuracy", 0));
        }
        return lastInside;
    }

    /**
     * Android puts a phone that lies still into a deep sleep and gives out no positions. It wakes at
     * once if the phone is moved, so while it sleeps the phone is still where it last was.
     */
    boolean reportAsleep() {
        PowerManager power = app.getSystemService(PowerManager.class);
        if (!power.isDeviceIdleMode() || !"in".equals(state()) || outSince() != 0 || lastInside() == null) return false;
        if (blockedBy() != null) return false;
        long now = System.currentTimeMillis();
        if (due(now)) add("in", now, lastInside(), null);
        else flush();
        return true;
    }

    /** Rings even in deep sleep, where Android allows it about once every nine minutes. */
    void setAlarm() {
        app.getSystemService(AlarmManager.class).setAndAllowWhileIdle(
            AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + heartbeatMs(), alarm());
    }
    void clearAlarm() { app.getSystemService(AlarmManager.class).cancel(alarm()); }

    private PendingIntent alarm() {
        Intent i = new Intent(app, Wakeups.class).setAction("com.rossoautoservice.ALARM");
        return PendingIntent.getBroadcast(app, 2, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private void leave(long at) {
        setOutSince(0);
        clearAlarm();
        setState("out");
        add("out", at, null, null);
    }

    private boolean due(long now) {
        long gap = "out".equals(state()) ? 6 * 3_600_000L : heartbeatMs();
        return now - store.getLong("lastAdded", 0) >= gap - 5_000;
    }

    // ---------- sending ----------

    private synchronized void add(String kind, long at, Location where, String detail) {
        try {
            JSONObject s = new JSONObject().put("at", at).put("kind", kind);
            // Position goes along only while inside. Outside, the phone keeps it to itself.
            if (where != null)
                s.put("lat", where.getLatitude()).put("lng", where.getLongitude()).put("accuracy", where.getAccuracy());
            if (detail != null) s.put("detail", detail);
            int battery = app.getSystemService(BatteryManager.class).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
            if (battery >= 0 && battery <= 100) s.put("battery", battery);
            JSONArray q = queue().put(s);
            while (q.length() > MAX_QUEUE) q.remove(0);
            store.edit().putString("queue", q.toString()).putLong("lastAdded", System.currentTimeMillis()).commit();
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
        announce();
        flush();
    }

    private synchronized void drop(int n) {
        JSONArray q = queue();
        for (int i = 0; i < n && q.length() > 0; i++) q.remove(0);
        store.edit().putString("queue", q.toString()).commit();
    }

    void flush() { network.execute(this::send); }
    void flush(Runnable then) { flush(); network.execute(then); }

    private void send() {
        while (true) {
            JSONArray q = queue();
            String token = token();
            String base = store.getString("apiBase", null);
            if (q.length() == 0 || token == null || base == null) return;
            HttpURLConnection c = null;
            try {
                JSONArray batch = new JSONArray();
                for (int i = 0; i < Math.min(200, q.length()); i++) batch.put(q.get(i));
                c = (HttpURLConnection) new URL(base + "/api/signals").openConnection();
                c.setConnectTimeout(15_000);
                c.setReadTimeout(20_000);
                c.setRequestMethod("POST");
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json");
                c.setRequestProperty("Authorization", "Bearer " + token);
                String body = new JSONObject().put("sentAt", System.currentTimeMillis()).put("signals", batch).toString();
                try (OutputStream out = c.getOutputStream()) {
                    out.write(body.getBytes(StandardCharsets.UTF_8));
                }
                int status = c.getResponseCode();
                if (status == 401) {
                    // Signed out: a new phone took over, or the person was turned off.
                    setToken(null);
                    main.post(this::stop);
                    return;
                }
                // Anything the server understood and refused would be refused again, so let it go.
                if (status != 200 && status != 400 && status != 403) return;
                drop(batch.length());
                announce();
                if (status == 200) {
                    try (InputStream in = c.getInputStream(); Scanner s = new Scanner(in, "UTF-8").useDelimiter("\\A")) {
                        JSONObject reply = new JSONObject(s.hasNext() ? s.next() : "{}");
                        main.post(() -> follow(reply));
                    }
                }
            } catch (Exception e) {
                return; // No internet. The queue is safe on the phone; the next report tries again.
            } finally {
                if (c != null) c.disconnect();
            }
        }
    }

    /** The bubble can be moved while phones are out; each report brings back the current one. */
    private void follow(JSONObject reply) {
        JSONObject p = reply.optJSONObject("place");
        String base = store.getString("apiBase", null);
        if (p == null || base == null) return;
        double lat = p.optDouble("lat"), lng = p.optDouble("lng");
        float radius = (float) p.optDouble("radiusM"), beat = (float) reply.optDouble("heartbeatMin", 5);
        if (lat != coordinate("lat") || lng != coordinate("lng") || radius != radius() || beat != store.getFloat("heartbeatMin", 5))
            start(base, lat, lng, radius, beat, null, null);
    }

    /** Wakes the tracker at the bubble's edge, after a restart, and after an app update. */
    public static final class Wakeups extends BroadcastReceiver {
        @Override
        public void onReceive(Context c, Intent i) {
            TrackerCore core = TrackerCore.get(c);
            if ("com.rossoautoservice.ALARM".equals(i.getAction())) {
                if (!"in".equals(core.state())) return;
                core.setAlarm();
                if (!core.reportAsleep()) core.wake(); // awake: look again for a fresh position
                return;
            }
            GeofencingEvent crossing = GeofencingEvent.fromIntent(i);
            // This is also how the system says it has stopped watching.
            if (crossing != null && crossing.hasError()) core.watched = false;
            core.begin(); // asks to watch again too, because a restart makes the system forget
        }
    }
}
