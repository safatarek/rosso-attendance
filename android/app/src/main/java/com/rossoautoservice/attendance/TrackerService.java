package com.rossoautoservice.attendance;

import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

/** Keeps the phone reporting while its owner is at work, with the notice Android requires. */
public final class TrackerService extends Service implements LocationListener {

    private static final String CHANNEL = "attendance";
    static volatile boolean alive = false;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private TrackerCore core;
    private LocationManager locations;
    private PowerManager.WakeLock awake;
    private long pace = 0;
    private long startedAt;
    private long lastFix;

    @Override
    public void onCreate() {
        super.onCreate();
        core = TrackerCore.get(this);
        locations = getSystemService(LocationManager.class);
        awake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "rosso:tracker");
        NotificationChannel channel = new NotificationChannel(CHANNEL, "Attendance", NotificationManager.IMPORTANCE_LOW);
        channel.setShowBadge(false);
        getSystemService(NotificationManager.class).createNotificationChannel(channel);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int id) {
        try {
            ServiceCompat.startForeground(this, 1, notice(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        } catch (RuntimeException e) {
            Log.w(TrackerCore.TAG, "The system would not allow tracking now", e);
            stopSelf();
            return START_NOT_STICKY;
        }
        // The alarm comes here every few minutes. Only a real start earns the minute of close looking.
        if (!alive) startedAt = lastFix = System.currentTimeMillis();
        alive = true;
        pace = 0;
        handler.removeCallbacksAndMessages(null);
        handler.post(this::tick);
        return START_STICKY;
    }

    private Notification notice() {
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        boolean here = "in".equals(core.state());
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notice)
            .setColor(0xFFE10600)
            .setContentTitle(core.title())
            .setContentText(here ? core.text() : "…")
            .setContentIntent(open)
            .setOngoing(true)
            .setSilent(true)
            .build();
    }

    /** Runs twice a minute: sets how often to look, and stops once the person is clearly away. */
    @SuppressLint("MissingPermission")
    private void tick() {
        if (!core.running()) { stopSelf(); return; }
        if (!core.permitted()) { core.begin(); stopSelf(); return; }

        long now = System.currentTimeMillis(), running = now - startedAt;
        boolean away = "out".equals(core.state());
        boolean waiting = core.queued() > 0 && running < 600_000;
        if (away && core.watched() && !waiting && running > 45_000) {
            stopSelf(); // the system watches the bubble from here
            return;
        }
        long every = running < 60_000 || (core.deciding() && running < 180_000) ? 5_000 : away ? 60_000 : 30_000;
        // Satellites drain a battery, so only for a close decision or when nothing else gives a position.
        boolean satellites = every == 5_000 || !locations.isProviderEnabled(LocationManager.NETWORK_PROVIDER) || now - lastFix > 120_000;
        long want = satellites ? -every : every;
        if (want != pace) {
            pace = want;
            locations.removeUpdates(this);
            for (String provider : new String[] { "fused", LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER })
                if (locations.getAllProviders().contains(provider) && (satellites || !provider.equals(LocationManager.GPS_PROVIDER)))
                    locations.requestLocationUpdates(provider, every, 0f, this, Looper.getMainLooper());
        }
        if (core.queued() > 0) core.flush();
        handler.postDelayed(this::tick, 30_000);
    }

    @Override
    public void onLocationChanged(Location fix) {
        if (System.currentTimeMillis() - fix.getTime() > 60_000 || !fix.hasAccuracy()) return;
        // A vague position settles nothing, so it must not keep the satellites switched off.
        if (!"unsure".equals(core.where(fix))) lastFix = System.currentTimeMillis();
        String before = core.state();
        boolean deciding = core.deciding();
        core.onFix(fix);
        if (before == null ? core.state() != null : !before.equals(core.state())) {
            awake.acquire(30_000); // long enough to deliver the change before the phone sleeps
            startedAt = System.currentTimeMillis();
            getSystemService(NotificationManager.class).notify(1, notice());
        }
        if (deciding != core.deciding()) {
            handler.removeCallbacksAndMessages(null);
            handler.post(this::tick);
        }
    }

    @Override public void onProviderEnabled(String provider) { core.begin(); }
    // Also called at once for any source that is simply not in use, so it must not restart anything.
    @Override public void onProviderDisabled(String provider) { core.checkBlocked(); }
    @Override public void onStatusChanged(String provider, int status, Bundle extras) {}
    @Override public IBinder onBind(Intent intent) { return null; }

    @Override
    public void onDestroy() {
        alive = false;
        handler.removeCallbacksAndMessages(null);
        locations.removeUpdates(this);
        if (awake.isHeld()) awake.release();
        super.onDestroy();
    }
}
