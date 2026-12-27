package com.privatechat.micpermission;

import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The microphone permission itself is declared in this module's manifest and
 * requested by Capacitor's bridge when the WebView asks for audio capture. This
 * class only exists so a denied permission can send the user to the right place
 * instead of leaving them with an error message.
 */
@CapacitorPlugin(name = "MicPermission")
public class MicPermissionPlugin extends Plugin {

    @PluginMethod
    public void openSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.fromParts("package", getContext().getPackageName(), null));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject result = new JSObject();
            result.put("opened", true);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("SETTINGS_UNAVAILABLE", error);
        }
    }
}
