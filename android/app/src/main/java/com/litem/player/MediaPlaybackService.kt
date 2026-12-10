package com.litem.player

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.MediaPlayer
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class MediaPlaybackService : Service() {

    interface PlaybackListener {
        fun onTimeUpdate(currentSec: Double, durationSec: Double)
        fun onPlayStateChanged(playing: Boolean)
        fun onTrackEnded()
        fun onNextRequested()
        fun onPrevRequested()
        fun onPlaybackError()
        fun onExternalPlayPauseRequested(playing: Boolean)
        fun onExternalSeekRequested(seconds: Double)
        fun onExternalStopRequested()
    }

    companion object {
        const val ACTION_PLAY_URL = "com.litem.player.ACTION_PLAY_URL"
        const val ACTION_SYNC_EXTERNAL = "com.litem.player.ACTION_SYNC_EXTERNAL"
        const val ACTION_PAUSE = "com.litem.player.ACTION_PAUSE"
        const val ACTION_RESUME = "com.litem.player.ACTION_RESUME"
        const val ACTION_TOGGLE = "com.litem.player.ACTION_TOGGLE"
        const val ACTION_NEXT = "com.litem.player.ACTION_NEXT"
        const val ACTION_PREV = "com.litem.player.ACTION_PREV"
        const val ACTION_SEEK = "com.litem.player.ACTION_SEEK"
        const val ACTION_SET_VOLUME = "com.litem.player.ACTION_SET_VOLUME"
        const val ACTION_STOP = "com.litem.player.ACTION_STOP"

        const val EXTRA_URL = "url"
        const val EXTRA_TITLE = "title"
        const val EXTRA_ARTIST = "artist"
        const val EXTRA_ALBUM = "album"
        const val EXTRA_SEEK_SEC = "seek_sec"
        const val EXTRA_VOLUME = "volume"
        const val EXTRA_PLAYING = "playing"
        const val EXTRA_POSITION_SEC = "position_sec"
        const val EXTRA_DURATION_SEC = "duration_sec"
        const val EXTRA_ARTWORK_URL = "artwork_url"
        const val EXTRA_ACCENT_COLOR = "accent_color"

        private const val CHANNEL_ID = "litem_playback_channel"
        private const val NOTIF_ID = 4101
        private const val DEFAULT_ACCENT_COLOR = -10262799 // #6366F1

        @Volatile
        var listener: PlaybackListener? = null

        @Volatile
        var isServiceForeground: Boolean = false
    }

    private var player: MediaPlayer? = null
    private var mediaSession: MediaSession? = null
    private var audioManager: AudioManager? = null
    private var notificationManager: NotificationManager? = null
    private var audioFocusRequest: AudioFocusRequest? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    private var currentTitle: String = "LiteM"
    private var currentArtist: String = "Ad-free music"
    private var currentAlbum: String = "LiteM"
    private var currentArtworkUrl: String = ""
    private var currentAccentColor: Int = DEFAULT_ACCENT_COLOR
    private var currentArtworkBitmap: Bitmap? = null
    private var currentVolume: Float = 0.8f
    private var isPrepared: Boolean = false
    private var isPlaying: Boolean = false
    private var externalMode: Boolean = false
    private var externalPositionMs: Long = 0L
    private var externalDurationMs: Long = -1L
    private var nativeDurationMs: Long = -1L
    private var isForeground: Boolean = false

    private val handler = Handler(Looper.getMainLooper())
    private val artworkExecutor = Executors.newSingleThreadExecutor()
    private val artworkCache = object : LinkedHashMap<String, Bitmap>(8, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Bitmap>?): Boolean {
            return size > 6
        }
    }

    private val progressRunnable = object : Runnable {
        override fun run() {
            val p = player
            if (p != null && isPrepared && isPlaying) {
                try {
                    val curSec = p.currentPosition / 1000.0
                    val durSec = if (p.duration > 0) p.duration / 1000.0 else 0.0
                    listener?.onTimeUpdate(curSec, durSec)
                    updateSessionPlaybackState(true, p.currentPosition.toLong())
                } catch (_: Throwable) {
                }
                handler.postDelayed(this, 1000L)
            }
        }
    }

    private val noisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) {
                pausePlayback()
            }
        }
    }

    private val focusChangeListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
        // In externalMode, Chromium WebView manages Android audio focus directly.
        if (externalMode) return@OnAudioFocusChangeListener

        when (focusChange) {
            AudioManager.AUDIOFOCUS_LOSS,
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> pausePlayback()
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                try {
                    player?.setVolume(currentVolume * 0.25f, currentVolume * 0.25f)
                } catch (_: Throwable) {
                }
            }
            AudioManager.AUDIOFOCUS_GAIN -> {
                try {
                    player?.setVolume(currentVolume, currentVolume)
                } catch (_: Throwable) {
                }
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        audioManager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        notificationManager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        createNotificationChannel()
        initMediaSession()
        initLocks()

        val filter = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(noisyReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            registerReceiver(noisyReceiver, filter)
        }
    }

    private fun initLocks() {
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "LiteM:AudioWakeLock").apply {
            setReferenceCounted(false)
        }
        val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        @Suppress("DEPRECATION")
        wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "LiteM:WifiLock").apply {
            setReferenceCounted(false)
        }
    }

    private fun acquireLocks() {
        try {
            if (wakeLock?.isHeld == false) {
                wakeLock?.acquire(4 * 60 * 60 * 1000L)
            }
            if (wifiLock?.isHeld == false) {
                wifiLock?.acquire()
            }
        } catch (_: Throwable) {
        }
    }

    private fun releaseLocks() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
            if (wifiLock?.isHeld == true) wifiLock?.release()
        } catch (_: Throwable) {
        }
    }

    private fun initMediaSession() {
        mediaSession = MediaSession(this, "LiteMMediaSession").apply {
            setCallback(object : MediaSession.Callback() {
                override fun onPlay() {
                    resumePlayback()
                }

                override fun onPause() {
                    pausePlayback()
                }

                override fun onSkipToNext() {
                    listener?.onNextRequested()
                }

                override fun onSkipToPrevious() {
                    listener?.onPrevRequested()
                }

                override fun onSeekTo(pos: Long) {
                    seekToSec(pos / 1000.0)
                }

                override fun onStop() {
                    stopPlayback()
                }
            })
            isActive = true
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_PLAY_URL -> {
                externalMode = false
                val url = intent.getStringExtra(EXTRA_URL)
                currentTitle = intent.getStringExtra(EXTRA_TITLE) ?: "LiteM"
                currentArtist = intent.getStringExtra(EXTRA_ARTIST) ?: "LiteM"
                currentAlbum = intent.getStringExtra(EXTRA_ALBUM) ?: "LiteM"
                val artworkUrl = intent.getStringExtra(EXTRA_ARTWORK_URL) ?: ""
                val accentColor = parseAccentColor(intent.getStringExtra(EXTRA_ACCENT_COLOR))
                currentAccentColor = accentColor
                nativeDurationMs = -1L
                applyArtworkAndColor(artworkUrl, accentColor)
                if (!url.isNullOrBlank()) {
                    playStreamUrl(url)
                }
            }
            ACTION_SYNC_EXTERNAL -> {
                val title = intent.getStringExtra(EXTRA_TITLE) ?: "LiteM"
                val artist = intent.getStringExtra(EXTRA_ARTIST) ?: "Ad-free music"
                val album = intent.getStringExtra(EXTRA_ALBUM) ?: "LiteM"
                val playing = intent.getBooleanExtra(EXTRA_PLAYING, false)
                val posSec = intent.getDoubleExtra(EXTRA_POSITION_SEC, 0.0)
                val durSec = intent.getDoubleExtra(EXTRA_DURATION_SEC, 0.0)
                val artworkUrl = intent.getStringExtra(EXTRA_ARTWORK_URL) ?: ""
                val accentColorHex = intent.getStringExtra(EXTRA_ACCENT_COLOR)
                syncExternalSession(title, artist, album, playing, posSec, durSec, artworkUrl, accentColorHex)
            }
            ACTION_PAUSE -> pausePlayback()
            ACTION_RESUME -> resumePlayback()
            ACTION_TOGGLE -> if (isPlaying) pausePlayback() else resumePlayback()
            ACTION_NEXT -> listener?.onNextRequested()
            ACTION_PREV -> listener?.onPrevRequested()
            ACTION_SEEK -> seekToSec(intent.getDoubleExtra(EXTRA_SEEK_SEC, 0.0))
            ACTION_SET_VOLUME -> {
                val vol = intent.getIntExtra(EXTRA_VOLUME, 80).coerceIn(0, 100) / 100f
                currentVolume = vol
                try {
                    player?.setVolume(vol, vol)
                } catch (_: Throwable) {
                }
            }
            ACTION_STOP -> stopPlayback()
        }
        return START_NOT_STICKY
    }

    private fun parseAccentColor(hex: String?): Int {
        if (hex.isNullOrBlank()) return DEFAULT_ACCENT_COLOR
        return try {
            Color.parseColor(hex.trim())
        } catch (_: Throwable) {
            DEFAULT_ACCENT_COLOR
        }
    }

    private fun buildAccentArtworkFallback(accentColor: Int): Bitmap {
        val size = 128
        val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        val r = Color.red(accentColor)
        val g = Color.green(accentColor)
        val b = Color.blue(accentColor)
        val deepColor = Color.rgb((r * 0.28f).toInt(), (g * 0.28f).toInt(), (b * 0.28f).toInt())
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = LinearGradient(
                0f,
                0f,
                size.toFloat(),
                size.toFloat(),
                accentColor,
                deepColor,
                Shader.TileMode.CLAMP
            )
        }
        canvas.drawRect(0f, 0f, size.toFloat(), size.toFloat(), paint)
        return bmp
    }

    private fun applyArtworkAndColor(artworkUrl: String, accentColor: Int) {
        val artworkChanged = currentArtworkUrl != artworkUrl
        currentArtworkUrl = artworkUrl

        val cached = if (artworkUrl.isNotEmpty()) artworkCache[artworkUrl] else null
        if (cached != null && !cached.isRecycled) {
            currentArtworkBitmap = cached
            return
        }

        if (artworkChanged || currentArtworkBitmap == null) {
            currentArtworkBitmap = buildAccentArtworkFallback(accentColor)
        }

        if (artworkUrl.isBlank() || !(artworkUrl.startsWith("https://") || artworkUrl.startsWith("http://"))) {
            return
        }

        artworkExecutor.execute {
            val decoded = fetchScaledBitmap(artworkUrl) ?: return@execute
            handler.post {
                artworkCache[artworkUrl] = decoded
                if (currentArtworkUrl == artworkUrl) {
                    currentArtworkBitmap = decoded
                    val durMs = if (externalMode) externalDurationMs else nativeDurationMs
                    updateSessionMetadata(durMs)
                    refreshNotification(isPlaying, forceForeground = false)
                }
            }
        }
    }

    private fun fetchScaledBitmap(urlString: String): Bitmap? {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(urlString).openConnection() as HttpURLConnection).apply {
                connectTimeout = 4000
                readTimeout = 4000
                instanceFollowRedirects = true
                setRequestProperty("User-Agent", "LiteM-Android/1.0")
            }
            if (conn.responseCode !in 200..299) return null

            val buffer = ByteArrayOutputStream()
            conn.inputStream.use { input ->
                val chunk = ByteArray(8192)
                var total = 0
                while (true) {
                    val read = input.read(chunk)
                    if (read <= 0) break
                    total += read
                    if (total > 1_500_000) return null
                    buffer.write(chunk, 0, read)
                }
            }
            val bytes = buffer.toByteArray()
            if (bytes.isEmpty()) return null

            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            val maxDim = maxOf(bounds.outWidth, bounds.outHeight)
            var sampleSize = 1
            while (maxDim / sampleSize > 256) {
                sampleSize *= 2
            }

            val decodeOpts = BitmapFactory.Options().apply {
                inSampleSize = sampleSize
                inPreferredConfig = Bitmap.Config.ARGB_8888
            }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts)
        } catch (_: Throwable) {
            null
        } finally {
            try {
                conn?.disconnect()
            } catch (_: Throwable) {
            }
        }
    }

    private fun syncExternalSession(
        title: String,
        artist: String,
        album: String,
        playing: Boolean,
        posSec: Double,
        durSec: Double,
        artworkUrl: String,
        accentColorHex: String?
    ) {
        if (!externalMode) {
            handler.removeCallbacks(progressRunnable)
            try {
                player?.reset()
                player?.release()
            } catch (_: Throwable) {
            }
            player = null
            isPrepared = false
            // Release any prior native focus so WebView's audio session never conflicts.
            abandonFocus()
        }

        externalMode = true
        val trackChanged = currentTitle != title || currentArtist != artist
        val parsedColor = parseAccentColor(accentColorHex)
        val colorChanged = currentAccentColor != parsedColor
        val artworkChanged = currentArtworkUrl != artworkUrl

        currentTitle = title
        currentArtist = artist
        currentAlbum = album
        currentAccentColor = parsedColor
        externalPositionMs = (posSec.coerceAtLeast(0.0) * 1000.0).toLong()
        externalDurationMs = if (durSec > 0) (durSec * 1000.0).toLong() else -1L

        val wasPlaying = isPlaying
        isPlaying = playing

        if (playing) {
            acquireLocks()
        } else {
            releaseLocks()
        }

        if (trackChanged || colorChanged || artworkChanged) {
            applyArtworkAndColor(artworkUrl, parsedColor)
        }

        if (trackChanged || colorChanged || artworkChanged || externalDurationMs > 0) {
            updateSessionMetadata(externalDurationMs)
        }
        updateSessionPlaybackState(playing, externalPositionMs)

        if (!isForeground || wasPlaying != playing) {
            refreshNotification(playing, forceForeground = true)
        } else if (trackChanged || colorChanged || artworkChanged) {
            refreshNotification(playing, forceForeground = false)
        }
    }

    private fun requestFocus(): Boolean {
        val am = audioManager ?: return true
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val attrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                .build()
            val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(attrs)
                .setOnAudioFocusChangeListener(focusChangeListener)
                .build()
            audioFocusRequest = req
            am.requestAudioFocus(req) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        } else {
            @Suppress("DEPRECATION")
            am.requestAudioFocus(
                focusChangeListener,
                AudioManager.STREAM_MUSIC,
                AudioManager.AUDIOFOCUS_GAIN
            ) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        }
    }

    private fun abandonFocus() {
        val am = audioManager ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            audioFocusRequest?.let {
                try {
                    am.abandonAudioFocusRequest(it)
                } catch (_: Throwable) {
                }
            }
            audioFocusRequest = null
        } else {
            @Suppress("DEPRECATION")
            am.abandonAudioFocus(focusChangeListener)
        }
    }

    private fun playStreamUrl(url: String) {
        isPrepared = false
        isPlaying = false
        handler.removeCallbacks(progressRunnable)
        requestFocus()
        acquireLocks()
        updateSessionMetadata(-1L)
        refreshNotification(true, forceForeground = true)

        try {
            player?.reset()
            player?.release()
        } catch (_: Throwable) {
        }

        val mp = MediaPlayer().apply {
            setWakeMode(applicationContext, PowerManager.PARTIAL_WAKE_LOCK)
            setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build()
            )
            setVolume(currentVolume, currentVolume)
            setOnPreparedListener { readyPlayer ->
                this@MediaPlaybackService.isPrepared = true
                this@MediaPlaybackService.isPlaying = true
                readyPlayer.start()
                val durMs = if (readyPlayer.duration > 0) readyPlayer.duration.toLong() else -1L
                nativeDurationMs = durMs
                updateSessionMetadata(durMs)
                updateSessionPlaybackState(true, 0L)
                refreshNotification(true, forceForeground = true)
                listener?.onPlayStateChanged(true)
                handler.post(progressRunnable)
            }
            setOnCompletionListener {
                this@MediaPlaybackService.isPlaying = false
                handler.removeCallbacks(progressRunnable)
                updateSessionPlaybackState(false, 0L)
                listener?.onPlayStateChanged(false)
                listener?.onTrackEnded()
            }
            setOnErrorListener { _, _, _ ->
                this@MediaPlaybackService.isPrepared = false
                this@MediaPlaybackService.isPlaying = false
                handler.removeCallbacks(progressRunnable)
                releaseLocks()
                listener?.onPlayStateChanged(false)
                listener?.onPlaybackError()
                true
            }
        }
        player = mp
        try {
            mp.setDataSource(url)
            mp.prepareAsync()
        } catch (_: Throwable) {
            listener?.onPlaybackError()
        }
    }

    private fun pausePlayback() {
        if (externalMode) {
            isPlaying = false
            releaseLocks()
            updateSessionPlaybackState(false, externalPositionMs)
            refreshNotification(false, forceForeground = true)
            listener?.onExternalPlayPauseRequested(false)
            return
        }
        val p = player ?: return
        if (isPrepared && isPlaying) {
            try {
                p.pause()
            } catch (_: Throwable) {
            }
        }
        isPlaying = false
        handler.removeCallbacks(progressRunnable)
        releaseLocks()
        val pos = if (isPrepared) p.currentPosition.toLong() else 0L
        updateSessionPlaybackState(false, pos)
        refreshNotification(false, forceForeground = true)
        listener?.onPlayStateChanged(false)
    }

    private fun resumePlayback() {
        if (externalMode) {
            acquireLocks()
            isPlaying = true
            updateSessionPlaybackState(true, externalPositionMs)
            refreshNotification(true, forceForeground = true)
            listener?.onExternalPlayPauseRequested(true)
            return
        }
        val p = player ?: return
        if (!isPrepared) return
        requestFocus()
        acquireLocks()
        try {
            p.start()
            isPlaying = true
            updateSessionPlaybackState(true, p.currentPosition.toLong())
            refreshNotification(true, forceForeground = true)
            listener?.onPlayStateChanged(true)
            handler.post(progressRunnable)
        } catch (_: Throwable) {
        }
    }

    private fun seekToSec(seconds: Double) {
        if (externalMode) {
            externalPositionMs = (seconds.coerceAtLeast(0.0) * 1000.0).toLong()
            updateSessionPlaybackState(isPlaying, externalPositionMs)
            listener?.onExternalSeekRequested(seconds.coerceAtLeast(0.0))
            return
        }
        val p = player ?: return
        if (!isPrepared) return
        val targetMs = (seconds.coerceAtLeast(0.0) * 1000.0).toInt()
        try {
            p.seekTo(targetMs)
            updateSessionPlaybackState(isPlaying, targetMs.toLong())
            val durSec = if (p.duration > 0) p.duration / 1000.0 else 0.0
            listener?.onTimeUpdate(targetMs / 1000.0, durSec)
        } catch (_: Throwable) {
        }
    }

    private fun stopPlayback() {
        val wasExternal = externalMode
        externalMode = false
        isPrepared = false
        isPlaying = false
        handler.removeCallbacks(progressRunnable)
        try {
            player?.stop()
            player?.release()
        } catch (_: Throwable) {
        }
        player = null
        releaseLocks()
        abandonFocus()
        updateSessionPlaybackState(false, 0L)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
        isForeground = false
        isServiceForeground = false
        stopSelf()
        if (wasExternal) {
            listener?.onExternalStopRequested()
        }
    }

    private fun updateSessionMetadata(durationMs: Long) {
        val builder = MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, currentTitle)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, currentArtist)
            .putString(MediaMetadata.METADATA_KEY_ALBUM, currentAlbum)
        if (durationMs > 0) {
            builder.putLong(MediaMetadata.METADATA_KEY_DURATION, durationMs)
        }
        currentArtworkBitmap?.let { bmp ->
            if (!bmp.isRecycled) {
                builder.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, bmp)
                builder.putBitmap(MediaMetadata.METADATA_KEY_ART, bmp)
            }
        }
        mediaSession?.setMetadata(builder.build())
    }

    private fun updateSessionPlaybackState(playing: Boolean, positionMs: Long) {
        val state = if (playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED
        val actions = PlaybackState.ACTION_PLAY or
            PlaybackState.ACTION_PAUSE or
            PlaybackState.ACTION_PLAY_PAUSE or
            PlaybackState.ACTION_SKIP_TO_NEXT or
            PlaybackState.ACTION_SKIP_TO_PREVIOUS or
            PlaybackState.ACTION_SEEK_TO or
            PlaybackState.ACTION_STOP
        mediaSession?.setPlaybackState(
            PlaybackState.Builder()
                .setActions(actions)
                .setState(state, positionMs, if (playing) 1.0f else 0f)
                .build()
        )
    }

    private fun refreshNotification(playing: Boolean, forceForeground: Boolean) {
        val notif = buildNotification(playing)
        if (!isForeground || forceForeground) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
            } else {
                startForeground(NOTIF_ID, notif)
            }
            isForeground = true
            isServiceForeground = true
        } else {
            notificationManager?.notify(NOTIF_ID, notif)
        }
    }

    private fun buildNotification(playing: Boolean): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val contentPi = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val prevPi = serviceActionPi(1, ACTION_PREV)
        val togglePi = serviceActionPi(2, ACTION_TOGGLE)
        val nextPi = serviceActionPi(3, ACTION_NEXT)

        val toggleIcon = if (playing) {
            android.R.drawable.ic_media_pause
        } else {
            android.R.drawable.ic_media_play
        }
        val toggleLabel = if (playing) "Pause" else "Play"

        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }

        builder
            .setSmallIcon(R.drawable.ic_litem_notif)
            .setContentTitle(currentTitle)
            .setContentText(currentArtist)
            .setColor(currentAccentColor)
            .setContentIntent(contentPi)
            .setOngoing(playing)
            .setShowWhen(false)
            .setVisibility(Notification.VISIBILITY_PUBLIC)

        if (currentAlbum.isNotBlank() && currentAlbum != "LiteM") {
            builder.setSubText(currentAlbum)
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            builder.setColorized(true)
        }

        currentArtworkBitmap?.let { bmp ->
            if (!bmp.isRecycled) {
                builder.setLargeIcon(bmp)
            }
        }

        @Suppress("DEPRECATION")
        return builder
            .addAction(Notification.Action.Builder(android.R.drawable.ic_media_previous, "Previous", prevPi).build())
            .addAction(Notification.Action.Builder(toggleIcon, toggleLabel, togglePi).build())
            .addAction(Notification.Action.Builder(android.R.drawable.ic_media_next, "Next", nextPi).build())
            .setStyle(
                Notification.MediaStyle()
                    .setMediaSession(mediaSession?.sessionToken)
                    .setShowActionsInCompactView(0, 1, 2)
            )
            .build()
    }

    private fun serviceActionPi(requestCode: Int, action: String): PendingIntent {
        val intent = Intent(this, MediaPlaybackService::class.java).apply {
            this.action = action
        }
        return PendingIntent.getService(
            this,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "LiteM Playback",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Background music playback controls"
                setShowBadge(false)
            }
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(channel)
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        handler.removeCallbacks(progressRunnable)
        artworkExecutor.shutdownNow()
        currentArtworkBitmap = null
        artworkCache.clear()
        try {
            unregisterReceiver(noisyReceiver)
        } catch (_: Throwable) {
        }
        try {
            player?.release()
        } catch (_: Throwable) {
        }
        player = null
        isForeground = false
        isServiceForeground = false
        releaseLocks()
        abandonFocus()
        mediaSession?.release()
        mediaSession = null
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
