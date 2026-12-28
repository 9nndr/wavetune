package com.wavetune.android

import android.app.DownloadManager
import android.content.Context
import android.media.RingtoneManager
import android.net.Uri
import android.os.Environment
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import org.schabi.newpipe.extractor.NewPipe
import org.schabi.newpipe.extractor.ServiceList
import org.schabi.newpipe.extractor.downloader.Downloader
import org.schabi.newpipe.extractor.downloader.Request as NpRequest
import org.schabi.newpipe.extractor.downloader.Response as NpResponse
import org.schabi.newpipe.extractor.stream.StreamInfo
import java.io.File

object NativeStreamEngine {
    private val http = OkHttpClient.Builder().build()
    @Volatile private var initialized = false

    fun ensureInit() {
        if (initialized) return
        synchronized(this) {
            if (initialized) return
            NewPipe.init(OkHttpNpDownloader(http))
            initialized = true
        }
    }

    fun searchYouTubeMusic(query: String): String {
        return try {
            ensureInit()
            val yt = ServiceList.YouTube
            val extractor = yt.getSearchExtractor(query)
            extractor.fetchPage()
            val arr = JSONArray()
            extractor.initialPage.items.take(20).forEach { item ->
                arr.put(JSONObject().apply {
                    put("id", item.url)
                    put("title", item.name)
                    put("artist", "YouTube / Stream")
                    put("url", item.url)
                    put("source", "stream")
                })
            }
            arr.toString()
        } catch (e: Exception) {
            "[]"
        }
    }

    fun resolveBestAudioUrl(pageUrl: String): String {
        return try {
            ensureInit()
            val info = StreamInfo.getInfo(ServiceList.YouTube, pageUrl)
            // Prefer highest-quality Opus/M4A audio stream
            val best = info.audioStreams
                .sortedWith(
                    compareByDescending<org.schabi.newpipe.extractor.stream.AudioStream> {
                        it.format?.suffix.equals("webm", ignoreCase = true) ||
                            it.format?.suffix.equals("opus", ignoreCase = true)
                    }.thenByDescending { it.averageBitrate }
                )
                .firstOrNull()
            best?.content ?: ""
        } catch (e: Exception) {
            ""
        }
    }

    fun downloadOffline(context: Context, audioUrl: String, title: String): Boolean {
        return try {
            val safe = title.replace(Regex("[^a-zA-Z0-9._-]"), "_").take(64).ifBlank { "track" }
            val req = DownloadManager.Request(Uri.parse(audioUrl)).apply {
                setTitle(title)
                setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                setDestinationInExternalPublicDir(Environment.DIRECTORY_MUSIC, "WaveTune/$safe.m4a")
            }
            val dm = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            dm.enqueue(req)
            true
        } catch (e: Exception) {
            false
        }
    }

    fun setRingtoneFromFile(context: Context, filePath: String): Boolean {
        return try {
            val file = File(filePath)
            if (!file.exists()) return false
            RingtoneManager.setActualDefaultRingtoneUri(
                context,
                RingtoneManager.TYPE_RINGTONE,
                Uri.fromFile(file)
            )
            true
        } catch (e: Exception) {
            false
        }
    }
}

private class OkHttpNpDownloader(private val client: OkHttpClient) : Downloader() {
    override fun execute(request: NpRequest): NpResponse {
        val builder = Request.Builder().url(request.url())
        request.headers().forEach { (k, vals) -> vals.forEach { v -> builder.addHeader(k, v) } }
        val body = request.dataToSend()?.toRequestBody()
        builder.method(request.httpMethod(), body)
        client.newCall(builder.build()).execute().use { resp ->
            val headers = mutableMapOf<String, MutableList<String>>()
            resp.headers.toMultimap().forEach { (k, v) -> headers[k] = v.toMutableList() }
            return NpResponse(
                resp.code,
                resp.message,
                headers,
                resp.body?.string() ?: "",
                resp.request.url.toString()
            )
        }
    }
}
