package io.appium.apksim;

import android.net.LocalSocket;
import android.net.LocalSocketAddress;
import android.webkit.WebView;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;

/**
 * Connects one test WebView to the driver's local bridge. Call attach once on the UI thread.
 * The worker handles socket I/O and posts scripts to the WebView for evaluation.
 * The driver supplies the DOM commands and interprets their results.
 */
public final class ApkSimWebView {
    private ApkSimWebView() {}

    public static void attach(WebView view) {
        attach(view, () -> {});
    }

    static void attach(WebView view, Runnable onClose) {
        String name = System.getenv("APKSIM_WEB_SOCKET");
        String token = System.getenv("APKSIM_WEB_TOKEN");
        if (name == null || token == null) return;
        new Thread(() -> {
            try (LocalSocket socket = new LocalSocket()) {
                LocalSocketAddress.Namespace namespace = name.startsWith("/")
                        ? LocalSocketAddress.Namespace.FILESYSTEM : LocalSocketAddress.Namespace.ABSTRACT;
                socket.connect(new LocalSocketAddress(name, namespace));
                BufferedReader input = new BufferedReader(new InputStreamReader(
                        socket.getInputStream(), StandardCharsets.UTF_8));
                PrintWriter output = new PrintWriter(new OutputStreamWriter(
                        socket.getOutputStream(), StandardCharsets.UTF_8), true);
                output.println(token);
                String line;
                while ((line = input.readLine()) != null) {
                    // The prefix is also valid JavaScript for older helpers.
                    int end = line.indexOf("*/");
                    long timeout = line.startsWith("/*") && end > 2
                            ? Long.parseLong(line.substring(2, end)) : 30000;
                    String script = line;
                    ArrayBlockingQueue<String> reply = new ArrayBlockingQueue<>(1);
                    Runnable evaluate = () -> view.evaluateJavascript(script,
                            value -> reply.offer(value == null ? "null" : value));
                    view.post(evaluate);
                    // Each evaluation owns its queue. Ignore late callbacks after timeout.
                    String result = reply.poll(timeout, TimeUnit.MILLISECONDS);
                    if (result == null) {
                        // A busy UI thread may still have the command queued. Avoid a late click.
                        view.removeCallbacks(evaluate);
                    }
                    output.println(result == null ? "{\"timeout\":true}" : result);
                    if (output.checkError()) return;
                }
            } catch (IOException e) {
                android.util.Log.w("ApkSimWebView", "Test connection closed", e);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } finally {
                onClose.run();
            }
        }, "ApkSimWebView").start();
    }
}
