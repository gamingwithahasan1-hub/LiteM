package com.litem.player

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Message
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject

class MainActivity : Activity(), MediaPlaybackService.PlaybackListener {

    private class LiteMWebView(context: Context) : WebView(context) {
        @Volatile
        var keepAliveInBackground: Boolean = false

        override fun onWindowVisibilityChanged(visibility: Int) {
            if (keepAliveInBackground && visibility != View.VISIBLE) {
                super.onWindowVisibilityChanged(View.VISIBLE)
            } else {
                super.onWindowVisibilityChanged(visibility)
            }
        }
    }

    private lateinit var webView: LiteMWebView
    private var pendingAuthUri: Uri? = null
    private var pageReady: Boolean = false
    private var authPopupDialog: Dialog? = null

    companion object {
        private const val CHROME_MOBILE_UA =
            "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 101)
            }
        }

        MediaPlaybackService.listener = this
        captureAuthIntent(intent)

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/") { path ->
                val cleanPath = path.trimStart('/').ifEmpty { "index.html" }
                if (cleanPath.contains("..")) return@addPathHandler null
                try {
                    val input = assets.open("www/$cleanPath")
                    val mime = when {
                        cleanPath.endsWith(".html") -> "text/html"
                        cleanPath.endsWith(".js") || cleanPath.endsWith(".mjs") -> "application/javascript"
                        cleanPath.endsWith(".css") -> "text/css"
                        cleanPath.endsWith(".json") || cleanPath.endsWith(".webmanifest") -> "application/json"
                        cleanPath.endsWith(".svg") -> "image/svg+xml"
                        cleanPath.endsWith(".png") -> "image/png"
                        cleanPath.endsWith(".jpg") || cleanPath.endsWith(".jpeg") -> "image/jpeg"
                        cleanPath.endsWith(".ico") -> "image/x-icon"
                        else -> "application/octet-stream"
                    }
                    WebResourceResponse(mime, "UTF-8", input)
                } catch (_: Throwable) {
                    null
                }
            }
            .build()

        CookieManager.getInstance().setAcceptCookie(true)

        webView = LiteMWebView(this).apply {
            setBackgroundColor(0xFF000000.toInt())
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
            }
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                mediaPlaybackRequiresUserGesture = false
                mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                setSupportMultipleWindows(true)
                javaScriptCanOpenWindowsAutomatically = true
                setSupportZoom(false)
                builtInZoomControls = false
                displayZoomControls = false
                allowFileAccess = false
                allowContentAccess = false
                cacheMode = WebSettings.LOAD_DEFAULT
                userAgentString = CHROME_MOBILE_UA
            }

            CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)
            addJavascriptInterface(LiteMJsBridge(), "LiteMAndroid")

            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? {
                    return assetLoader.shouldInterceptRequest(request.url)
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest
                ): Boolean {
                    val uri = request.url
                    if (uri.scheme == "litem" && uri.host == "auth") {
                        deliverAuthUri(uri)
                        return true
                    }
                    return false
                }

                override fun onPageFinished(view: WebView?, url: String?) {
                    super.onPageFinished(view, url)
                    pageReady = true
                    pendingAuthUri?.let {
                        pendingAuthUri = null
                        deliverAuthUri(it)
                    }
                }
            }

            webChromeClient = object : WebChromeClient() {
                override fun onCreateWindow(
                    view: WebView?,
                    isDialog: Boolean,
                    isUserGesture: Boolean,
                    resultMsg: Message?
                ): Boolean {
                    val popupWebView = WebView(this@MainActivity).apply {
                        settings.javaScriptEnabled = true
                        settings.domStorageEnabled = true
                        settings.setSupportMultipleWindows(false)
                        settings.javaScriptCanOpenWindowsAutomatically = true
                        settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                        settings.userAgentString = CHROME_MOBILE_UA
                        layoutParams = ViewGroup.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT
                        )
                    }
                    CookieManager.getInstance().setAcceptThirdPartyCookies(popupWebView, true)

                    val dialog = Dialog(
                        this@MainActivity,
                        android.R.style.Theme_DeviceDefault_NoActionBar
                    ).apply {
                        setContentView(popupWebView)
                        setCancelable(true)
                        setOnDismissListener {
                            if (authPopupDialog === this) {
                                authPopupDialog = null
                            }
                            popupWebView.destroy()
                        }
                    }

                    popupWebView.webViewClient = object : WebViewClient() {
                        override fun shouldInterceptRequest(
                            v: WebView,
                            request: WebResourceRequest
                        ): WebResourceResponse? {
                            return assetLoader.shouldInterceptRequest(request.url)
                        }

                        override fun shouldOverrideUrlLoading(
                            v: WebView,
                            request: WebResourceRequest
                        ): Boolean {
                            val uri = request.url
                            if (uri.scheme == "litem" && uri.host == "auth") {
                                deliverAuthUri(uri)
                                dialog.dismiss()
                                return true
                            }
                            return false
                        }
                    }

                    popupWebView.webChromeClient = object : WebChromeClient() {
                        override fun onCloseWindow(window: WebView?) {
                            dialog.dismiss()
                        }
                    }

                    authPopupDialog?.dismiss()
                    authPopupDialog = dialog
                    dialog.show()

                    val transport = resultMsg?.obj as? WebView.WebViewTransport
                    if (transport != null) {
                        transport.webView = popupWebView
                        resultMsg.sendToTarget()
                        return true
                    }
                    dialog.dismiss()
                    return false
                }
            }
        }

        setContentView(webView)
        webView.loadUrl("https://appassets.androidplatform.net/index.html")
    }

    override fun onResume() {
        super.onResume()
        if (::webView.isInitialized) {
            webView.onResume()
            webView.resumeTimers()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        captureAuthIntent(intent)
    }

    private fun captureAuthIntent(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme == "litem" && data.host == "auth") {
            if (pageReady && ::webView.isInitialized) {
                deliverAuthUri(data)
            } else {
                pendingAuthUri = data
            }
        }
    }

    private fun deliverAuthUri(uri: Uri) {
        val idToken = uri.getQueryParameter("idToken") ?: ""
        val accessToken = uri.getQueryParameter("accessToken") ?: ""
        val displayName = uri.getQueryParameter("name") ?: ""
        if (idToken.isEmpty() && accessToken.isEmpty()) return

        val jsonPayload = JSONObject().apply {
            put("idToken", idToken)
            put("accessToken", accessToken)
            put("displayName", displayName)
        }.toString()

        runOnUiThread {
            if (::webView.isInitialized) {
                webView.evaluateJavascript(
                    "window.__litemNativeBridge?.onAuthResult?.($jsonPayload)",
                    null
                )
            }
        }
    }

    private fun startServiceCommand(action: String, extras: Intent.() -> Unit = {}) {
        val intent = Intent(this, MediaPlaybackService::class.java).apply {
            this.action = action
            extras()
        }
        val needsForeground = !MediaPlaybackService.isServiceForeground && (
            action == MediaPlaybackService.ACTION_PLAY_URL ||
                (action == MediaPlaybackService.ACTION_SYNC_EXTERNAL &&
                    intent.getBooleanExtra(MediaPlaybackService.EXTRA_PLAYING, false))
            )
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && needsForeground) {
                startForegroundService(intent)
            } else {
                startService(intent)
            }
        } catch (_: Throwable) {
            try {
                startService(intent)
            } catch (_: Throwable) {
            }
        }
    }

    private fun evalBridge(jsCall: String) {
        runOnUiThread {
            if (::webView.isInitialized) {
                webView.evaluateJavascript("window.__litemNativeBridge?.$jsCall", null)
            }
        }
    }

    override fun onTimeUpdate(currentSec: Double, durationSec: Double) {
        evalBridge("onTimeUpdate($currentSec, $durationSec)")
    }

    override fun onPlayStateChanged(playing: Boolean) {
        evalBridge("onPlayStateChange($playing)")
    }

    override fun onTrackEnded() {
        evalBridge("onEnded()")
    }

    override fun onNextRequested() {
        evalBridge("onNext()")
    }

    override fun onPrevRequested() {
        evalBridge("onPrev()")
    }

    override fun onPlaybackError() {
        evalBridge("onError()")
    }

    override fun onExternalPlayPauseRequested(playing: Boolean) {
        runOnUiThread {
            if (::webView.isInitialized) {
                webView.keepAliveInBackground = playing
            }
        }
        evalBridge("onExternalPlayPause?.($playing)")
    }

    override fun onExternalSeekRequested(seconds: Double) {
        evalBridge("onExternalSeek?.($seconds)")
    }

    override fun onExternalStopRequested() {
        runOnUiThread {
            if (::webView.isInitialized) {
                webView.keepAliveInBackground = false
            }
        }
        evalBridge("onExternalStop?.()")
    }

    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        if (::webView.isInitialized && webView.canGoBack()) {
            webView.goBack()
        } else {
            // Keep music alive in background instead of tearing down activity
            moveTaskToBack(true)
        }
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW && ::webView.isInitialized) {
            webView.clearCache(false)
            webView.evaluateJavascript("window.__litemBoostMemory?.()", null)
        }
    }

    override fun onDestroy() {
        authPopupDialog?.dismiss()
        authPopupDialog = null
        if (MediaPlaybackService.listener === this) {
            MediaPlaybackService.listener = null
        }
        if (::webView.isInitialized) {
            webView.destroy()
        }
        super.onDestroy()
    }

    inner class LiteMJsBridge {
        @JavascriptInterface
        fun isNativeAudioSupported(): Boolean = true

        @JavascriptInterface
        fun openExternalUrl(url: String) {
            if (!(url.startsWith("https://") || url.startsWith("http://"))) return
            runOnUiThread {
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                } catch (_: Throwable) {
                }
            }
        }

        @JavascriptInterface
        fun syncExternalState(
            title: String,
            artist: String,
            album: String,
            playing: Boolean,
            positionSec: Double,
            durationSec: Double,
            artworkUrl: String,
            accentColorHex: String
        ) {
            runOnUiThread {
                if (::webView.isInitialized) {
                    webView.keepAliveInBackground = playing
                }
            }
            startServiceCommand(MediaPlaybackService.ACTION_SYNC_EXTERNAL) {
                putExtra(MediaPlaybackService.EXTRA_TITLE, title)
                putExtra(MediaPlaybackService.EXTRA_ARTIST, artist)
                putExtra(MediaPlaybackService.EXTRA_ALBUM, album)
                putExtra(MediaPlaybackService.EXTRA_PLAYING, playing)
                putExtra(MediaPlaybackService.EXTRA_POSITION_SEC, positionSec)
                putExtra(MediaPlaybackService.EXTRA_DURATION_SEC, durationSec)
                putExtra(MediaPlaybackService.EXTRA_ARTWORK_URL, artworkUrl)
                putExtra(MediaPlaybackService.EXTRA_ACCENT_COLOR, accentColorHex)
            }
        }

        @JavascriptInterface
        fun playTrack(
            url: String,
            title: String,
            artist: String,
            album: String,
            artworkUrl: String,
            accentColorHex: String
        ) {
            runOnUiThread {
                if (::webView.isInitialized) {
                    webView.keepAliveInBackground = false
                }
            }
            startServiceCommand(MediaPlaybackService.ACTION_PLAY_URL) {
                putExtra(MediaPlaybackService.EXTRA_URL, url)
                putExtra(MediaPlaybackService.EXTRA_TITLE, title)
                putExtra(MediaPlaybackService.EXTRA_ARTIST, artist)
                putExtra(MediaPlaybackService.EXTRA_ALBUM, album)
                putExtra(MediaPlaybackService.EXTRA_ARTWORK_URL, artworkUrl)
                putExtra(MediaPlaybackService.EXTRA_ACCENT_COLOR, accentColorHex)
            }
        }

        @JavascriptInterface
        fun pause() {
            runOnUiThread {
                if (::webView.isInitialized) {
                    webView.keepAliveInBackground = false
                }
            }
            startServiceCommand(MediaPlaybackService.ACTION_PAUSE)
        }

        @JavascriptInterface
        fun resume() {
            startServiceCommand(MediaPlaybackService.ACTION_RESUME)
        }

        @JavascriptInterface
        fun seekTo(seconds: Double) {
            startServiceCommand(MediaPlaybackService.ACTION_SEEK) {
                putExtra(MediaPlaybackService.EXTRA_SEEK_SEC, seconds)
            }
        }

        @JavascriptInterface
        fun setVolume(volume0to100: Int) {
            startServiceCommand(MediaPlaybackService.ACTION_SET_VOLUME) {
                putExtra(MediaPlaybackService.EXTRA_VOLUME, volume0to100)
            }
        }

        @JavascriptInterface
        fun stop() {
            runOnUiThread {
                if (::webView.isInitialized) {
                    webView.keepAliveInBackground = false
                }
            }
            startServiceCommand(MediaPlaybackService.ACTION_STOP)
        }
    }
}
