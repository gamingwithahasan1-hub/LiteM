package com.litem.player

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

data class ResolvedAudioStream(
    val url: String,
    val userAgent: String,
    val mimeType: String,
    val durationSec: Double,
    val expiresAtMs: Long
)

object NativeStreamResolver {

    private const val MAX_CACHE_ENTRIES = 20
    private val cacheLock = Any()
    private val cache = object : LinkedHashMap<String, ResolvedAudioStream>(MAX_CACHE_ENTRIES, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, ResolvedAudioStream>?): Boolean {
            return size > MAX_CACHE_ENTRIES
        }
    }

    private data class ClientSpec(
        val clientName: String,
        val clientId: String,
        val clientVersion: String,
        val userAgent: String,
        val osName: String,
        val osVersion: String,
        val deviceMake: String,
        val deviceModel: String,
        val androidSdkVersion: Int?
    )

    private val CLIENTS = listOf(
        ClientSpec(
            clientName = "ANDROID_VR",
            clientId = "28",
            clientVersion = "1.65.10",
            userAgent = "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
            osName = "Android",
            osVersion = "12L",
            deviceMake = "Oculus",
            deviceModel = "Quest 3",
            androidSdkVersion = 32
        ),
        ClientSpec(
            clientName = "iOS",
            clientId = "5",
            clientVersion = "20.11.6",
            userAgent = "com.google.ios.youtube/20.11.6 (iPhone10,4; U; CPU iOS 16_7_7 like Mac OS X)",
            osName = "iOS",
            osVersion = "16.7.7.20H330",
            deviceMake = "Apple",
            deviceModel = "iPhone10,4",
            androidSdkVersion = null
        ),
        ClientSpec(
            clientName = "ANDROID",
            clientId = "3",
            clientVersion = "21.03.36",
            userAgent = "com.google.android.youtube/21.03.36(Linux; U; Android 16; en_US; SM-S908E Build/TP1A.220624.014) gzip",
            osName = "Android",
            osVersion = "13",
            deviceMake = "Samsung",
            deviceModel = "SM-S908E",
            androidSdkVersion = 36
        )
    )

    fun resolve(videoId: String, quality: String, serverBaseUrl: String?): ResolvedAudioStream? {
        if (!isValidVideoId(videoId)) return null
        val normalizedQuality = if (quality == "eco") "eco" else "best"
        val cacheKey = "$videoId:$normalizedQuality"
        val now = System.currentTimeMillis()

        synchronized(cacheLock) {
            val cached = cache[cacheKey]
            if (cached != null && now < cached.expiresAtMs - 120_000L) {
                return cached
            }
        }

        for (spec in CLIENTS) {
            val resolved = queryInnerTube(videoId, normalizedQuality, spec)
            if (resolved != null) {
                synchronized(cacheLock) {
                    cache[cacheKey] = resolved
                }
                return resolved
            }
        }

        val cleanBase = serverBaseUrl?.trim()?.trimEnd('/') ?: ""
        if (cleanBase.startsWith("https://") || cleanBase.startsWith("http://")) {
            val resolved = queryServerFallback(videoId, normalizedQuality, cleanBase)
            if (resolved != null) {
                synchronized(cacheLock) {
                    cache[cacheKey] = resolved
                }
                return resolved
            }
        }

        return null
    }

    fun clearCache() {
        synchronized(cacheLock) {
            cache.clear()
        }
    }

    private fun isValidVideoId(id: String): Boolean {
        if (id.length !in 4..32) return false
        for (ch in id) {
            val ok = ch in 'a'..'z' || ch in 'A'..'Z' || ch in '0'..'9' || ch == '_' || ch == '-'
            if (!ok) return false
        }
        return true
    }

    private fun queryInnerTube(
        videoId: String,
        quality: String,
        spec: ClientSpec
    ): ResolvedAudioStream? {
        var conn: HttpURLConnection? = null
        return try {
            val endpoint = URL("https://www.youtube.com/youtubei/v1/player?prettyPrint=false")
            conn = (endpoint.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 3500
                readTimeout = 4500
                doOutput = true
                instanceFollowRedirects = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Accept", "*/*")
                setRequestProperty("User-Agent", spec.userAgent)
                setRequestProperty("X-YouTube-Client-Name", spec.clientId)
                setRequestProperty("X-YouTube-Client-Version", spec.clientVersion)
                setRequestProperty("Origin", "https://www.youtube.com")
            }

            val clientObj = JSONObject().apply {
                put("hl", "en")
                put("gl", "US")
                put("clientName", spec.clientName)
                put("clientVersion", spec.clientVersion)
                put("userAgent", spec.userAgent)
                put("platform", "MOBILE")
                put("clientFormFactor", "SMALL_FORM_FACTOR")
                put("osName", spec.osName)
                put("osVersion", spec.osVersion)
                put("deviceMake", spec.deviceMake)
                put("deviceModel", spec.deviceModel)
                if (spec.androidSdkVersion != null) {
                    put("androidSdkVersion", spec.androidSdkVersion)
                }
            }
            val payload = JSONObject().apply {
                put("videoId", videoId)
                put("contentCheckOk", true)
                put("racyCheckOk", true)
                put("context", JSONObject().put("client", clientObj))
            }

            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                writer.write(payload.toString())
                writer.flush()
            }

            if (conn.responseCode !in 200..299) return null

            val body = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use {
                it.readText()
            }
            val json = JSONObject(body)
            val status = json.optJSONObject("playabilityStatus")?.optString("status") ?: ""
            if (status != "OK" && status.isNotEmpty()) return null

            val streamingData = json.optJSONObject("streamingData") ?: return null
            val adaptive = streamingData.optJSONArray("adaptiveFormats")
            val chosen = pickBestAudioFormat(adaptive, quality) ?: return null

            val url = chosen.optString("url", "")
            if (!url.startsWith("https://")) return null

            val host = URL(url).host.lowercase()
            if (!host.endsWith(".googlevideo.com")) return null

            val mime = chosen.optString("mimeType", "audio/mp4")
            val durationMs = chosen.optString("approxDurationMs", "0").toLongOrNull() ?: 0L
            val lengthSec = json.optJSONObject("videoDetails")?.optString("lengthSeconds", "0")?.toDoubleOrNull() ?: 0.0
            val durSec = if (durationMs > 0L) durationMs / 1000.0 else lengthSec

            val expireMs = parseExpireMs(url) ?: (System.currentTimeMillis() + 30 * 60 * 1000L)
            ResolvedAudioStream(
                url = url,
                userAgent = spec.userAgent,
                mimeType = mime,
                durationSec = durSec,
                expiresAtMs = expireMs
            )
        } catch (_: Throwable) {
            null
        } finally {
            try {
                conn?.disconnect()
            } catch (_: Throwable) {
            }
        }
    }

    private fun pickBestAudioFormat(formats: JSONArray?, quality: String): JSONObject? {
        if (formats == null || formats.length() == 0) return null

        val mp4Candidates = mutableListOf<JSONObject>()
        val opusCandidates = mutableListOf<JSONObject>()

        for (i in 0 until formats.length()) {
            val item = formats.optJSONObject(i) ?: continue
            val directUrl = item.optString("url", "")
            if (!directUrl.startsWith("https://")) continue
            val mime = item.optString("mimeType", "").lowercase()
            if (!mime.startsWith("audio/")) continue

            if (mime.startsWith("audio/mp4")) {
                mp4Candidates.add(item)
            } else if (mime.startsWith("audio/webm")) {
                opusCandidates.add(item)
            }
        }

        // Strongly prefer AAC audio/mp4 for universal hardware decoding & lowest battery draw.
        val pool = when {
            mp4Candidates.isNotEmpty() -> mp4Candidates
            android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q && opusCandidates.isNotEmpty() -> opusCandidates
            else -> return null
        }

        return if (quality == "eco") {
            pool.minByOrNull { it.optInt("bitrate", Int.MAX_VALUE) }
        } else {
            // Pick solid 96-160kbps stream when available instead of bloated 256kbps to keep RAM/battery low
            val balanced = pool.filter { it.optInt("bitrate", 0) in 96_000..192_000 }
            if (balanced.isNotEmpty()) {
                balanced.maxByOrNull { it.optInt("bitrate", 0) }
            } else {
                pool.maxByOrNull { it.optInt("bitrate", 0) }
            }
        }
    }

    private fun queryServerFallback(
        videoId: String,
        quality: String,
        serverBaseUrl: String
    ): ResolvedAudioStream? {
        var conn: HttpURLConnection? = null
        return try {
            val encodedId = URLEncoder.encode(videoId, "UTF-8")
            val qParam = if (quality == "eco") "eco" else "best"
            val url = URL("$serverBaseUrl/api/music/stream/$encodedId?quality=$qParam")
            conn = (url.openConnection() as HttpURLConnection).apply {
                connectTimeout = 2500
                readTimeout = 2500
                instanceFollowRedirects = true
            }
            if (conn.responseCode !in 200..299) return null
            val body = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use {
                it.readText()
            }
            val json = JSONObject(body)
            if (json.optString("mode") != "audio") return null
            val audioPath = json.optString("audioUrl", "")
            if (audioPath.isBlank()) return null
            val fullAudioUrl = if (audioPath.startsWith("http://") || audioPath.startsWith("https://")) {
                audioPath
            } else {
                "$serverBaseUrl/${audioPath.trimStart('/')}"
            }
            ResolvedAudioStream(
                url = fullAudioUrl,
                userAgent = "LiteM-Android/1.0",
                mimeType = json.optString("mimeType", "audio/mp4"),
                durationSec = 0.0,
                expiresAtMs = System.currentTimeMillis() + 25 * 60 * 1000L
            )
        } catch (_: Throwable) {
            null
        } finally {
            try {
                conn?.disconnect()
            } catch (_: Throwable) {
            }
        }
    }

    private fun parseExpireMs(url: String): Long? {
        val idx = url.indexOf("expire=")
        if (idx < 0) return null
        val start = idx + 7
        var end = url.indexOf('&', start)
        if (end < 0) end = url.length
        val sec = url.substring(start, end).toLongOrNull() ?: return null
        return sec * 1000L
    }
}
