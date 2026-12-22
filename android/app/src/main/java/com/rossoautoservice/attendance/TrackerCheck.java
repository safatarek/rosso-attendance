package com.rossoautoservice.attendance;

import android.annotation.SuppressLint;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.location.LocationManager;
import android.os.CancellationSignal;
import androidx.core.content.ContextCompat;
import androidx.core.location.LocationManagerCompat;
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.Deque;

/**
 * Looks about once every quarter of an hour, in case nothing woke the tracker at the bubble's edge or the
 * phone closed it. Also delivers anything still waiting. Android puts it off while a phone lies still.
 */
public final class TrackerCheck extends JobService {

    private static final int ID = 1;
    private CancellationSignal cancel;

    static void schedule(Context c) {
        JobScheduler jobs = c.getSystemService(JobScheduler.class);
        if (jobs.getPendingJob(ID) == null)
            jobs.schedule(new JobInfo.Builder(ID, new ComponentName(c, TrackerCheck.class))
                // Only in the last five minutes of each quarter, so two looks are never half an hour apart.
                .setPeriodic(15 * 60_000L, 5 * 60_000L).setPersisted(true).build());
    }

    static void cancel(Context c) { c.getSystemService(JobScheduler.class).cancel(ID); }

    @Override
    public boolean onStartJob(JobParameters job) {
        TrackerCore core = TrackerCore.get(this);
        if (!core.running() || TrackerService.alive) return false;
        core.checkBlocked();
        if (!core.precise() || !core.hasBackground()) return false;
        cancel = new CancellationSignal();
        look(core, new ArrayDeque<>(Arrays.asList(LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER)), job);
        return true;
    }

    @SuppressLint("MissingPermission")
    private void look(TrackerCore core, Deque<String> sources, JobParameters job) {
        LocationManager locations = getSystemService(LocationManager.class);
        String source = sources.poll();
        if (source == null) {
            finish(core, job);
        } else if (!locations.getAllProviders().contains(source) || !locations.isProviderEnabled(source)) {
            look(core, sources, job);
        } else {
            LocationManagerCompat.getCurrentLocation(locations, source, cancel, ContextCompat.getMainExecutor(this), fix -> {
                if (fix == null || !fix.hasAccuracy() || "unsure".equals(core.where(fix))) {
                    look(core, sources, job);
                } else {
                    core.onFix(fix);
                    finish(core, job);
                }
            });
        }
    }

    private void finish(TrackerCore core, JobParameters job) {
        if ("in".equals(core.state()) || core.deciding()) core.wake();
        core.flush(() -> jobFinished(job, false));
    }

    @Override
    public boolean onStopJob(JobParameters job) {
        if (cancel != null) cancel.cancel();
        return false;
    }
}
