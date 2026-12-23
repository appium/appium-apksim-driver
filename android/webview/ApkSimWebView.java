package io.appium.apksim;

import android.net.LocalSocket;
import android.net.LocalSocketAddress;
import android.util.Base64;
import android.view.View;
import android.webkit.WebView;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Connects one test WebView to the driver's local bridge. Call attach once on the UI thread.
 * The worker handles socket I/O and posts scripts to the WebView for evaluation.
 * The driver supplies the DOM commands and interprets their results.
 */
public final class ApkSimWebView implements View.OnAttachStateChangeListener {
    private final Runnable onClose;
    private LocalSocket socket;
    private Thread worker;

    private ApkSimWebView(Runnable onClose) {
        this.onClose = onClose;
    }

    public static void attach(WebView view) {
        attach(view, () -> {});
    }

    static void attach(WebView view, Runnable onClose) {
        String path = System.getenv("APKSIM_WEB_SOCKET");
        String token = System.getenv("APKSIM_WEB_TOKEN");
        if (path == null || path.isEmpty() || token == null || token.isEmpty()) return;
        ApkSimWebView listener = new ApkSimWebView(onClose);
        view.addOnAttachStateChangeListener(listener);
        if (view.isAttachedToWindow()) listener.onViewAttachedToWindow(view);
    }

    @Override public void onViewAttachedToWindow(View view) {
        LocalSocket connection = new LocalSocket();
        socket = connection;
        worker = new Thread(() -> {
            try (LocalSocket client = connection) {
                String name = System.getenv("APKSIM_WEB_SOCKET");
                client.connect(new LocalSocketAddress(name, LocalSocketAddress.Namespace.FILESYSTEM));
                if (!Thread.currentThread().isInterrupted()) {
                    serve((WebView) view, client, System.getenv("APKSIM_WEB_TOKEN"));
                }
            } catch (IOException e) {
                if (!Thread.currentThread().isInterrupted()) {
                    android.util.Log.w("ApkSimWebView", "Test connection closed", e);
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } finally {
                if (!Thread.currentThread().isInterrupted()) onClose.run();
            }
        }, "ApkSimWebView");
        worker.start();
    }

    @Override public void onViewDetachedFromWindow(View view) {
        // Wake the worker whether it is waiting for JavaScript or reading a command.
        worker.interrupt();
        try {
            socket.shutdownInput();
        } catch (IOException ignored) {
            // The driver may already have closed the session.
        }
    }

    private static void serve(WebView view, LocalSocket socket, String token)
            throws IOException, InterruptedException {
        BufferedReader input = new BufferedReader(new InputStreamReader(
                socket.getInputStream(), StandardCharsets.UTF_8));
        PrintWriter output = new PrintWriter(new OutputStreamWriter(
                socket.getOutputStream(), StandardCharsets.UTF_8), true);
        // Authenticate the host before sending the token or accepting scripts.
        String challenge = "3 " + UUID.randomUUID();
        String expected;
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(token.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            expected = Base64.encodeToString(mac.doFinal(challenge.getBytes(StandardCharsets.UTF_8)),
                    Base64.NO_WRAP) + "\n";
        } catch (GeneralSecurityException e) {
            throw new IOException("Cannot authenticate WebView host", e);
        }
        socket.setSoTimeout(3000);
        output.println(challenge);
        for (int i = 0; i < expected.length(); i++) {
            if (input.read() != expected.charAt(i)) throw new IOException("Invalid WebView host");
        }
        socket.setSoTimeout(0);
        // Protocol 2 supports per-request deadlines and timeout replies.
        output.println(token + " 2");
        String line;
        while ((line = input.readLine()) != null) {
            // The prefix is also valid JavaScript for older helpers.
            int end = line.indexOf("*/");
            long timeout = 30000;
            if (line.startsWith("/*") && end > 2) {
                try {
                    timeout = Long.parseLong(line.substring(2, end));
                } catch (NumberFormatException ignored) {
                    // A malformed or overflowing deadline uses the default.
                }
            }
            String script = line;
            ArrayBlockingQueue<String> reply = new ArrayBlockingQueue<>(1);
            Runnable evaluate = () -> view.evaluateJavascript(script,
                    value -> reply.offer(value == null ? "null" : value));
            view.post(evaluate);
            // Each evaluation owns its queue. Ignore late callbacks after timeout.
            // -1 represents the W3C null timeout. Detach interrupts either wait.
            String result = null;
            try {
                result = timeout == -1 ? reply.take() : reply.poll(timeout, TimeUnit.MILLISECONDS);
            } finally {
                // Only a queued UI task can be removed. JavaScript already sent
                // to the renderer may still run after a timeout.
                if (result == null) view.removeCallbacks(evaluate);
            }
            output.println(result == null ? "{\"timeout\":true}" : result);
            if (output.checkError()) return;
        }
    }
}
