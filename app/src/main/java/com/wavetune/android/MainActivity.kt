package com.wavetune.android

import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.graphics.Color
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import android.widget.Toast

class WaveDbHelper(context: Context) : SQLiteOpenHelper(context, "wavetune.sqlite3", null, 1) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID")
        db.execSQL("CREATE TABLE IF NOT EXISTS tracks(id TEXT PRIMARY KEY, json TEXT NOT NULL)")
        db.execSQL("CREATE TABLE IF NOT EXISTS playlists(id TEXT PRIMARY KEY, json TEXT NOT NULL)")
        db.execSQL("CREATE TABLE IF NOT EXISTS history(id INTEGER PRIMARY KEY AUTOINCREMENT, track_id TEXT NOT NULL, ts INTEGER NOT NULL)")
        db.execSQL("CREATE TABLE IF NOT EXISTS likes(track_id TEXT PRIMARY KEY, ts INTEGER NOT NULL)")
    }
    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit

    fun kvGet(key: String): String? {
        readableDatabase.rawQuery("SELECT value FROM kv WHERE key = ?", arrayOf(key)).use { c ->
            return if (c.moveToFirst()) c.getString(0) else null
        }
    }
    fun kvSet(key: String, value: String) {
        val cv = ContentValues().apply { put("key", key); put("value", value) }
        writableDatabase.insertWithOnConflict("kv", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }
}

class WaveBridge(private val context: Context, private val activity: MainActivity, private val db: WaveDbHelper) {
    @JavascriptInterface fun kvGet(key: String): String? = db.kvGet(key)
    @JavascriptInterface fun kvSet(key: String, value: String) = db.kvSet(key, value)
    @JavascriptInterface fun streamSearch(query: String): String = NativeStreamEngine.searchYouTubeMusic(query)
    @JavascriptInterface fun streamResolve(pageUrl: String): String = NativeStreamEngine.resolveBestAudioUrl(pageUrl)
    @JavascriptInterface fun downloadOffline(url: String, title: String): Boolean = NativeStreamEngine.downloadOffline(context, url, title)
    @JavascriptInterface fun setRingtone(path: String): Boolean = NativeStreamEngine.setRingtoneFromFile(context, path)
    @JavascriptInterface fun engineCapabilities(): String =
        """{"newpipe":true,"exoCache512mb":true,"mediaSession":true,"offlineDownload":true,"castRouter":true}"""
}

class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    private lateinit var db: WaveDbHelper

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        db = WaveDbHelper(this)
        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#0A0C12"))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.allowFileAccessFromFileURLs = true
            webChromeClient = WebChromeClient()
            webViewClient = WebViewClient()
            addJavascriptInterface(WaveBridge(this@MainActivity, this@MainActivity, db), "WaveAndroid")
            loadUrl("file:///android_asset/www/index.html")
        }
        setContentView(webView)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (shellAtHome) finish()
                else webView.evaluateJavascript("window.waveHandleBack && window.waveHandleBack()", null)
            }
        })

        promptLastCrashIfAny()
    }

    private var shellAtHome = true

    fun setShellAtHome(flag: Boolean) {
        shellAtHome = flag
    }

    private fun promptLastCrashIfAny() {
        val crash = WaveApp.readCrash(this)
        if (crash.isBlank()) return
        AlertDialog.Builder(this)
            .setTitle(getString(R.string.crash_title))
            .setMessage(getString(R.string.crash_message))
            .setPositiveButton(getString(R.string.crash_copy)) { _, _ ->
                WaveApp.copy(this, crash)
                Toast.makeText(this, getString(R.string.crash_copied), Toast.LENGTH_SHORT).show()
                WaveApp.clearCrash(this)
            }
            .setNegativeButton(getString(R.string.crash_later)) { _, _ -> }
            .setCancelable(true)
            .show()
    }

    override fun onPause() {
        super.onPause()
        webView.onPause()
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
    }

    override fun onDestroy() {
        webView.destroy()
        super.onDestroy()
    }
}
