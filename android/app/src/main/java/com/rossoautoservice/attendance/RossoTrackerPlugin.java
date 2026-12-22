package com.rossoautoservice.attendance;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import org.json.JSONObject;

@CapacitorPlugin(
    name = "RossoTracker",
    permissions = {
        @Permission(alias = "location", strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }),
        @Permission(alias = "background", strings = { Manifest.permission.ACCESS_BACKGROUND_LOCATION }),
        @Permission(alias = "notice", strings = { Manifest.permission.POST_NOTIFICATIONS }),
    }
)
public class RossoTrackerPlugin extends Plugin {

    private TrackerCore core;

    @Override
    public void load() {
        core = TrackerCore.get(getContext());
        core.listen(() -> notifyListeners("change", new JSObject()));
    }

    @PluginMethod
    public void getToken(PluginCall call) {
        String t = core.token();
        call.resolve(new JSObject().put("token", t == null ? JSONObject.NULL : t));
    }

    @PluginMethod
    public void setToken(PluginCall call) {
        core.setToken(call.getString("token"));
        call.resolve();
    }

    @PluginMethod
    public void start(PluginCall call) {
        core.start(
            call.getString("apiBase"), call.getDouble("lat"), call.getDouble("lng"),
            call.getDouble("radiusM").floatValue(), call.getDouble("heartbeatMin").floatValue(),
            call.getString("title"), call.getString("text"));
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        core.stop();
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        boolean some = core.granted(Manifest.permission.ACCESS_COARSE_LOCATION);
        boolean asked = getContext().getSharedPreferences("tracker", 0).contains("askedLocation");
        String state = core.state();
        PowerManager power = getContext().getSystemService(PowerManager.class);
        call.resolve(new JSObject()
            .put("permission", !some ? (asked ? "denied" : "notAsked") : core.hasBackground() ? "always" : "whileUsing")
            .put("precise", core.precise())
            .put("running", core.running())
            .put("inside", state == null ? JSONObject.NULL : (Object) state.equals("in"))
            .put("queued", core.queued())
            .put("batteryLimited", !power.isIgnoringBatteryOptimizations(getContext().getPackageName())));
    }

    // Android wants these one at a time: location first, then "all the time", then the notice.
    @PluginMethod
    public void askPermission(PluginCall call) {
        requestPermissionForAlias("location", call, "locationAnswered");
    }

    @PermissionCallback
    private void locationAnswered(PluginCall call) {
        getContext().getSharedPreferences("tracker", 0).edit().putBoolean("askedLocation", true).apply();
        if (core.precise() && !core.hasBackground() && Build.VERSION.SDK_INT >= 29) requestPermissionForAlias("background", call, "backgroundAnswered");
        else backgroundAnswered(call);
    }

    @PermissionCallback
    private void backgroundAnswered(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33) requestPermissionForAlias("notice", call, "allAnswered");
        else allAnswered(call);
    }

    @PermissionCallback
    private void allAnswered(PluginCall call) {
        core.begin();
        status(call);
    }

    @SuppressLint("BatteryLife")
    @PluginMethod
    public void askBattery(PluginCall call) {
        open(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS), call);
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        open(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS), call);
    }

    private void open(Intent intent, PluginCall call) {
        getActivity().startActivity(intent.setData(Uri.parse("package:" + getContext().getPackageName())));
        call.resolve();
    }

    @Override
    protected void handleOnResume() {
        // Coming back from Settings is when a permission has most likely changed.
        core.begin();
        notifyListeners("change", new JSObject());
    }
}
