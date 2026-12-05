package com.americanbestlife.translate;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// 用 Lark 登录 in the phone's browser (lib/native/larkSignIn.ts): Lark's pages
// can open the Lark app from there, which the app's web view can't come back
// from. The last page goes to abltranslate://sso?code=… (intent filter on
// MainActivity, launchMode singleTask → onNewIntent); that address goes back
// to the page, which trades the one-time code (with its secret) for the login.
@CapacitorPlugin(name = "AppSignIn")
public class AppSignInPlugin extends Plugin {
    private PluginCall pending;
    private String scheme;
    private boolean left;

    @PluginMethod
    public void signIn(PluginCall call) {
        String url = call.getString("url");
        String s = call.getString("scheme");
        if (url == null || !url.startsWith("https://") || s == null || s.isEmpty()) {
            call.reject("bad options");
            return;
        }
        if (pending != null) pending.reject("cancelled", "cancelled");
        pending = call;
        scheme = s;
        left = false;
        call.setKeepAlive(true);
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            getActivity().startActivity(intent);
        } catch (ActivityNotFoundException e) {
            finish(null, "no browser");
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        Uri data = intent == null ? null : intent.getData();
        if (pending == null || data == null || scheme == null || !scheme.equals(data.getScheme())) return;
        finish(data.toString(), null);
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        if (pending != null) left = true;
    }

    // Back in the app without the link (the user came back by hand): give up
    // shortly after, unless the link arrives (onNewIntent comes before onResume)
    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (pending == null || !left) return;
        final PluginCall call = pending;
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            if (pending == call) finish(null, "cancelled");
        }, 1500);
    }

    private void finish(String url, String error) {
        PluginCall call = pending;
        pending = null;
        left = false;
        if (call == null) return;
        if (url != null) {
            JSObject ret = new JSObject();
            ret.put("url", url);
            call.resolve(ret);
        } else {
            call.reject(error, error);
        }
        call.setKeepAlive(false);
        call.release(getBridge());
    }
}
