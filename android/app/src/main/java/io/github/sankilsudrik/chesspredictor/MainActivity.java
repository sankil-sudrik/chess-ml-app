package io.github.sankilsudrik.chesspredictor;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Intent;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;

/** A full-screen page. The page and the models are files inside the APK. */
public class MainActivity extends Activity {
    // A reserved name that never exists on the internet; every request is answered below.
    private static final String HOST = "appassets.androidplatform.net";
    private static final String HOME = "https://" + HOST + "/index.html";
    private static final String FOLDER = "Chess Predictor";
    private static final int PICK_FILE = 1;
    private static final int TAKE_PHOTO = 2;

    private WebView web;
    private ValueCallback<Uri[]> picked;
    private Uri photo; // where the camera app puts its picture

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.paper));
        web = new WebView(this);
        root.addView(web);
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 30) {
            // Keep the page clear of the status bar, camera cut-out and keyboard.
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsets.CONSUMED;
            });
        }

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        web.addJavascriptInterface(new Files(), "AndroidFiles");
        web.setWebViewClient(new Assets());
        web.setWebChromeClient(new Picker());
        web.setBackgroundColor(getColor(R.color.paper));
        web.loadUrl(HOME);
    }

    /** Back closes an open window of the page first, then leaves the app. */
    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(function () {"
                + "var open = document.querySelectorAll('dialog[open]');"
                + "if (!open.length) return false;"
                + "var last = open[open.length - 1];"
                + "if (last.dispatchEvent(new Event('cancel', { cancelable: true }))) last.close();"
                + "return true; })()", closed -> {
            if ("true".equals(closed)) return;
            if (web.canGoBack()) web.goBack();
            else moveTaskToBack(true);
        });
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request == TAKE_PHOTO && result != RESULT_OK && photo != null) getContentResolver().delete(photo, null, null);
        if (picked == null) return;
        Uri file = result != RESULT_OK ? null : request == TAKE_PHOTO ? photo : data != null ? data.getData() : null;
        picked.onReceiveValue(file == null ? null : new Uri[] {file});
        picked = null;
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }

    private class Assets extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (!HOST.equals(url.getHost())) {
                return "blob".equals(url.getScheme()) || "data".equals(url.getScheme()) ? null : answer(404, "Not Found", "text/plain", null);
            }
            String path = String.valueOf(url.getPath()).substring(1);
            try {
                return answer(200, "OK", type(path), getAssets().open(path));
            } catch (IOException e) {
                return answer(404, "Not Found", "text/plain", null);
            }
        }

        private WebResourceResponse answer(int status, String reason, String type, InputStream body) {
            boolean text = type.startsWith("text/") || type.equals("application/json");
            return new WebResourceResponse(type, text ? "utf-8" : null, status, reason,
                    Collections.singletonMap("Cache-Control", "no-store"),
                    body == null ? new ByteArrayInputStream(new byte[0]) : body);
        }

        private String type(String path) {
            switch (path.substring(path.lastIndexOf('.') + 1)) {
                case "html": return "text/html";
                case "js": return "text/javascript";
                case "css": return "text/css";
                case "json": return "application/json";
                case "png": return "image/png";
                case "woff2": return "font/woff2";
                case "wasm": return "application/wasm";
                default: return "application/octet-stream";
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return !HOST.equals(request.getUrl().getHost());
        }

        /** The system closed the page to free memory: start again, the game is saved. */
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            ((FrameLayout) view.getParent()).removeView(view);
            view.destroy();
            web = null;
            recreate();
            return true;
        }
    }

    private class Picker extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (picked != null) picked.onReceiveValue(null);
            picked = callback;
            // Android has no type for .pt files, so all files are shown for them. The page checks the choice.
            String[] accept = params.getAcceptTypes();
            boolean image = accept.length > 0 && accept[0].startsWith("image/");
            // The camera app takes the photo, so this app needs no camera permission.
            if (image && params.isCaptureEnabled() && Build.VERSION.SDK_INT >= 29) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, "chess-board-" + System.currentTimeMillis() + ".jpg");
                values.put(MediaStore.MediaColumns.MIME_TYPE, "image/jpeg");
                photo = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                try {
                    startActivityForResult(new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, photo)
                            .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION), TAKE_PHOTO);
                    return true;
                } catch (ActivityNotFoundException e) {
                    if (photo != null) getContentResolver().delete(photo, null, null);
                }
            }
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE).setType(image ? "image/*" : "*/*");
            try {
                startActivityForResult(intent, PICK_FILE);
                return true;
            } catch (ActivityNotFoundException e) {
                picked = null;
                return false;
            }
        }
    }

    private class Files {
        /** Saves a game file in Download/Chess Predictor. Returns its place, or "" if it failed. */
        @JavascriptInterface
        public String save(String name, String text) {
            if (!name.matches("[A-Za-z0-9-]+\\.(pgn|json)")) return "";
            byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
            try {
                if (Build.VERSION.SDK_INT < 29) {
                    // Older phones need a permission for Download; the app's own folder does not.
                    File file = new File(getExternalFilesDir(null), name);
                    try (OutputStream out = new FileOutputStream(file)) {
                        out.write(bytes);
                    }
                    return file.getPath();
                }
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                values.put(MediaStore.MediaColumns.MIME_TYPE,
                        name.endsWith(".json") ? "application/json" : "application/x-chess-pgn");
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + FOLDER);
                Uri file = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (file == null) return "";
                try (OutputStream out = getContentResolver().openOutputStream(file)) {
                    out.write(bytes);
                }
                return "Download/" + FOLDER + "/" + name;
            } catch (IOException | RuntimeException e) {
                return "";
            }
        }
    }
}
