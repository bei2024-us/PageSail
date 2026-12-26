package com.readverse.app;

import android.os.Bundle;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        if (savedInstanceState == null) {
            final android.content.Context appContext = getApplicationContext();
            new Thread(() -> PageSailSharePlugin.cleanupTempViewRoot(appContext), "pagesail-temp-cleanup").start();
        }
        registerPlugin(PageSailSharePlugin.class);
        registerPlugin(LocalPodcastPlugin.class);
        super.onCreate(savedInstanceState);
        applyTabletFullscreen();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) applyTabletFullscreen();
    }

    private void applyTabletFullscreen() {
        if (getResources().getConfiguration().smallestScreenWidthDp < 600) return;
        WindowInsetsControllerCompat controller =
            WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        controller.hide(WindowInsetsCompat.Type.systemBars());
    }

    @Override
    public void onBackPressed() {
        if (getBridge() != null
            && getBridge().getWebView() != null
            && getBridge().getWebView().canGoBack()) {
            getBridge().getWebView().goBack();
            return;
        }
        super.onBackPressed();
    }
}
