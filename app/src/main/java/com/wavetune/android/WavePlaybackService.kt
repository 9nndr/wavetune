package com.wavetune.android

import android.content.Context
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import okhttp3.OkHttpClient
import java.io.File

@OptIn(UnstableApi::class)
class WavePlaybackService : MediaSessionService() {

    private var player: ExoPlayer? = null
    private var mediaSession: MediaSession? = null

    companion object {
        private const val MAX_CACHE_BYTES = 512L * 1024L * 1024L // 512 MB LRU Cache
        @Volatile private var cacheInstance: SimpleCache? = null

        fun getCache(context: Context): SimpleCache {
            return cacheInstance ?: synchronized(this) {
                cacheInstance ?: SimpleCache(
                    File(context.cacheDir, "wavetune_audio_cache"),
                    LeastRecentlyUsedCacheEvictor(MAX_CACHE_BYTES),
                    StandaloneDatabaseProvider(context)
                ).also { cacheInstance = it }
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        val okHttp = OkHttpClient.Builder().build()
        val upstream = OkHttpDataSource.Factory(okHttp)
        val cacheFactory = androidx.media3.datasource.cache.CacheDataSource.Factory()
            .setCache(getCache(this))
            .setUpstreamDataSourceFactory(upstream)

        val exo = ExoPlayer.Builder(this)
            .setMediaSourceFactory(DefaultMediaSourceFactory(cacheFactory))
            .setHandleAudioBecomingNoisy(true)
            .build()
        player = exo
        mediaSession = MediaSession.Builder(this, exo).build()
    }

    fun playUrl(url: String) {
        player?.apply {
            setMediaItem(MediaItem.fromUri(url))
            prepare()
            play()
        }
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = mediaSession

    override fun onDestroy() {
        mediaSession?.release()
        player?.release()
        mediaSession = null
        player = null
        super.onDestroy()
    }
}
