package dev.example.webcheck;

import android.app.Activity;
import android.os.Bundle;
import android.webkit.WebView;
import io.appium.apksim.ApkSimWebView;

public class MainActivity extends Activity {
    public static class Second extends MainActivity {}

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        WebView.setWebContentsDebuggingEnabled(true);
        WebView view = new WebView(this);
        setContentView(view);
        view.getSettings().setJavaScriptEnabled(true);
        ApkSimWebView.attach(view);
        String html = "<title>Demo</title><input id='field'>"
                + "<button id='go' onclick='this.textContent=document.querySelector(\"input\").value'>Ready</button>";
        if (this instanceof Second) html = "<title>Second</title><p id='second'>Second</p>";
        view.loadDataWithBaseURL("https://example.test/", html, "text/html", "UTF-8", null);
    }
}
