package com.readverse.app;

import android.os.Bundle;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.webkit.WebView;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static final float POINTER_SCROLL_SCALE = 0.30f;
    private static final float POINTER_SCROLL_MAX_AXIS = 1.5f;
    private boolean forwardingDampedScroll = false;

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
        installPointerScrollDamping();
    }

    private void installPointerScrollDamping() {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        WebView webView = getBridge().getWebView();
        webView.setOnGenericMotionListener((view, event) -> {
            if (forwardingDampedScroll
                || event.getAction() != MotionEvent.ACTION_SCROLL
                || (event.getSource() & InputDevice.SOURCE_CLASS_POINTER) == 0) {
                return false;
            }
            float rawV = event.getAxisValue(MotionEvent.AXIS_VSCROLL);
            float rawH = event.getAxisValue(MotionEvent.AXIS_HSCROLL);
            if (rawV == 0f && rawH == 0f) {
                return false;
            }
            float dampedV = Math.max(-POINTER_SCROLL_MAX_AXIS, Math.min(POINTER_SCROLL_MAX_AXIS, rawV * POINTER_SCROLL_SCALE));
            float dampedH = Math.max(-POINTER_SCROLL_MAX_AXIS, Math.min(POINTER_SCROLL_MAX_AXIS, rawH * POINTER_SCROLL_SCALE));

            int count = event.getPointerCount();
            MotionEvent.PointerProperties[] props = new MotionEvent.PointerProperties[count];
            MotionEvent.PointerCoords[] coords = new MotionEvent.PointerCoords[count];
            for (int i = 0; i < count; i++) {
                props[i] = new MotionEvent.PointerProperties();
                event.getPointerProperties(i, props[i]);
                coords[i] = new MotionEvent.PointerCoords();
                event.getPointerCoords(i, coords[i]);
                coords[i].setAxisValue(MotionEvent.AXIS_VSCROLL, dampedV);
                coords[i].setAxisValue(MotionEvent.AXIS_HSCROLL, dampedH);
            }
            MotionEvent damped = MotionEvent.obtain(
                event.getDownTime(),
                event.getEventTime(),
                event.getAction(),
                count,
                props,
                coords,
                event.getMetaState(),
                event.getButtonState(),
                event.getXPrecision(),
                event.getYPrecision(),
                event.getDeviceId(),
                event.getEdgeFlags(),
                event.getSource(),
                event.getFlags()
            );
            forwardingDampedScroll = true;
            try {
                return view.dispatchGenericMotionEvent(damped);
            } finally {
                forwardingDampedScroll = false;
                damped.recycle();
            }
        });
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
