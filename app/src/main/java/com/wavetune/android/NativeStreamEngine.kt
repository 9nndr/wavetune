package com.wavetune.android

import android.app.DownloadManager
import android.content.ContentValues
import android.content.Context
import android.media.RingtoneManager
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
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

/**
 * Native side of the online features. Every method returns a JSON object string so the
 * web layer can tell success, empty results and failures apart instead of guessing.
 */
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
            val items = JSONArray()
            extractor.initialPage.items.take(25).forEach { item ->
                items.put(JSONObject().apply {
                    put("id", "yt-" + Integer.toHexString(item.url.hashCode()))
                    put("title", item.name ?: "")
                    put("artist", "")
                    put("url", item.url)
                    put("duration", runCatching { item.duration }.getOrDefault(0L))
                    put("source", "youtube")
                })
            }
            JSONObject().put("ok", true).put("items", items).toString()
        } catch (e: Exception) {
            JSONObject()
                .put("ok", false)
                .put("items", JSONArray())
                .put("error", e.message ?: e.javaClass.simpleName)
                .toString()
        }
    }

    fun resolveBestAudioUrl(pageUrl: String): String {
        return try {
            ensureInit()
            val info = StreamInfo.getInfo(ServiceList.YouTube, pageUrl)
            val best = info.audioStreams
                .sortedWith(
                    compareByDescending<org.schabi.newpipe.extractor.stream.AudioStream> {
                        it.format?.suffix.equals("webm", ignoreCase = true) ||
                            it.format?.suffix.equals("opus", ignoreCase = true)
                    }.thenByDescending { it.averageBitrate }
                )
                .firstOrNull()
            if (best == null) {
                JSONObject().put("ok", false).put("error", "no-audio-stream").toString()
            } else {
                JSONObject()
                    .put("ok", true)
                    .put("url", best.content)
                    .put("title", info.name ?: "")
                    .put("duration", runCatching { info.duration }.getOrDefault(0L))
                    .toString()
            }
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("error", e.message ?: e.javaClass.simpleName).toString()
        }
    }

    fun downloadOffline(context: Context, audioUrl: String, title: String): String {
        return try {
            val safe = title.replace(Regex("[^a-zA-Z0-9._-]"), "_").take(64).ifBlank { "track" }
            val request = DownloadManager.Request(Uri.parse(audioUrl)).apply {
                setTitle(title)
                setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                setDestinationInExternalFilesDir(context, Environment.DIRECTORY_MUSIC, "WaveTune/$safe.m4a")
                setAllowedOverMetered(true)
                setAllowedOverRoaming(false)
            }
            val dm = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            val id = dm.enqueue(request)
            val dir = context.getExternalFilesDir(Environment.DIRECTORY_MUSIC)
            val path = File(File(dir, "WaveTune"), "$safe.m4a").absolutePath
            JSONObject().put("ok", true).put("id", id).put("path", path).toString()
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("error", e.message ?: e.javaClass.simpleName).toString()
        }
    }

    /** Copies the file into the system ringtones store, then makes it the default ringtone. */
    fun setRingtoneFromFile(context: Context, filePath: String): String {
        return try {
            val raw = if (filePath.startsWith("file://")) Uri.parse(filePath).path ?: filePath else filePath
            val file = File(raw)
            if (!file.exists()) {
                JSONObject().put("ok", false).put("error", "file-missing").toString()
            } else {
                val values = ContentValues().apply {
                    put(MediaStore.Audio.Media.DISPLAY_NAME, file.name)
                    put(MediaStore.Audio.Media.MIME_TYPE, "audio/mp4")
                    put(MediaStore.Audio.Media.IS_RINGTONE, true)
                    put(MediaStore.Audio.Media.IS_MUSIC, false)
                    put(MediaStore.Audio.Media.IS_NOTIFICATION, false)
                    put(MediaStore.Audio.Media.IS_ALARM, false)
                }
                val resolver = context.contentResolver
                val uri = resolver.insert(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, values)
                if (uri == null) {
                    JSONObject().put("ok", false).put("error", "mediastore-insert-failed").toString()
                } else {
                    resolver.openOutputStream(uri)?.use { out -> file.inputStream().use { it.copyTo(out) } }
                    RingtoneManager.setActualDefaultRingtoneUri(
                        context,
                        RingtoneManager.TYPE_RINGTONE,
                        uri
                    )
                    JSONObject().put("ok", true).put("uri", uri.toString()).toString()
                }
            }
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("error", e.message ?: e.javaClass.simpleName).toString()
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
