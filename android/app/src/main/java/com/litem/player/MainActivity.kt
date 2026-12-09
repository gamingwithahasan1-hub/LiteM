package com.litem.player

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ComponentCallbacks2
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewAssetLoader

class MainActivity : Activity(), MediaPlaybackService.PlaybackListener {

    private lateinit var webView: WebView

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 101)
            }
        }

        MediaPlaybackService.listener = this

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

        webView = WebView(this).apply {
            setBackgroundColor(0xFF000000.toInt())
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                mediaPlaybackRequiresUserGesture = false
                mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                setSupportZoom(false)
                builtInZoomControls = false
                displayZoomControls = false
                allowFileAccess = false
                allowContentAccess = false
                cacheMode = WebSettings.LOAD_DEFAULT
            }

            addJavascriptInterface(LiteMJsBridge(), "LiteMAndroid")

            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? {
                    return assetLoader.shouldInterceptRequest(request.url)
                }
            }
        }

        setContentView(webView)
        webView.loadUrl("https://appassets.androidplatform.net/index.html")
    }

    private fun startServiceCommand(action: String, extras: Intent.() -> Unit = {}) {
        val intent = Intent(this, MediaPlaybackService::class.java).apply {
            this.action = action
            extras()
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && action == MediaPlaybackService.ACTION_PLAY_URL) {
            startForegroundService(intent)
        } else {
            startService(intent)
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
        fun playTrack(url: String, title: String, artist: String, album: String, artworkUrl: String) {
            startServiceCommand(MediaPlaybackService.ACTION_PLAY_URL) {
                putExtra(MediaPlaybackService.EXTRA_URL, url)
                putExtra(MediaPlaybackService.EXTRA_TITLE, title)
                putExtra(MediaPlaybackService.EXTRA_ARTIST, artist)
                putExtra(MediaPlaybackService.EXTRA_ALBUM, album)
            }
        }

        @JavascriptInterface
        fun pause() {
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
            startServiceCommand(MediaPlaybackService.ACTION_STOP)
        }
    }
}
