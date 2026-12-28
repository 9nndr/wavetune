package com.wavetune.android

import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import android.widget.Toast
import org.json.JSONObject
import java.util.concurrent.Executors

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

/**
 * JS bridge. Slow calls (network extraction, downloads) run on a worker thread and answer
 * through window.__waveNativeCb(callbackId, jsonString), so the UI never blocks.
 */
class WaveBridge(
    private val context: Context,
    private val activity: MainActivity,
    private val db: WaveDbHelper
) {
    private val worker = Executors.newSingleThreadExecutor()

    private fun deliver(callbackId: String, payload: String) {
        val safeId = JSONObject.quote(callbackId)
        activity.runJs("window.__waveNativeCb && window.__waveNativeCb($safeId, ${JSONObject.quote(payload)});")
    }

    private fun answer(callbackId: String, block: () -> String) {
        worker.execute {
            val result = try {
                block()
            } catch (e: Exception) {
                JSONObject().put("ok", false).put("error", e.message ?: e.javaClass.simpleName).toString()
            }
            deliver(callbackId, result)
        }
    }

    // --- storage ---
    @JavascriptInterface fun kvGet(key: String): String? = db.kvGet(key)
    @JavascriptInterface fun kvSet(key: String, value: String) = db.kvSet(key, value)

    // --- online search / streaming ---
    @JavascriptInterface fun streamSearchAsync(query: String, callbackId: String) =
        answer(callbackId) { NativeStreamEngine.searchYouTubeMusic(query) }

    @JavascriptInterface fun streamResolveAsync(pageUrl: String, callbackId: String) =
        answer(callbackId) { NativeStreamEngine.resolveBestAudioUrl(pageUrl) }

    @JavascriptInterface fun downloadOfflineAsync(url: String, title: String, callbackId: String) =
        answer(callbackId) { NativeStreamEngine.downloadOffline(context, url, title) }

    @JavascriptInterface fun setRingtoneAsync(filePath: String, callbackId: String) =
        answer(callbackId) { NativeStreamEngine.setRingtoneFromFile(context, filePath) }

    @JavascriptInterface fun engineCapabilities(): String = JSONObject()
        .put("newpipe", true)
        .put("offlineDownload", true)
        .put("ringtone", true)
        .put("backgroundAudio", true)
        .put("mediaSession", false)
        .put("castRouter", false)
        .toString()

    // --- shell helpers ---
    @JavascriptInterface fun setAtHome(flag: Boolean) = activity.setShellAtHome(flag)

    @JavascriptInterface fun appVersion(): String = BuildConfig.VERSION_NAME

    @JavascriptInterface fun lastCrash(): String = WaveApp.readCrash(context)

    @JavascriptInterface fun copyText(text: String) {
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        cm.setPrimaryClip(ClipData.newPlainText("WaveTune", text))
    }

    @JavascriptInterface fun openUrl(url: String) {
        try {
            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            })
        } catch (_: Exception) {
        }
    }
}

class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    private lateinit var db: WaveDbHelper
    private var shellAtHome = true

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
            settings.userAgentString = (settings.userAgentString ?: "") + " WaveTune/" + BuildConfig.VERSION_NAME
            webChromeClient = WebChromeClient()
            webViewClient = WebViewClient()
            addJavascriptInterface(WaveBridge(this@MainActivity, this@MainActivity, db), "WaveAndroid")
            loadUrl("file:///android_asset/www/index.html")
        }
        setContentView(webView)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (shellAtHome) finish()
                else runJs("window.waveHandleBack && window.waveHandleBack();")
            }
        })

        promptLastCrashIfAny()
    }

    fun runJs(js: String) {
        runOnUiThread { if (!isFinishing) webView.evaluateJavascript(js, null) }
    }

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

    override fun onDestroy() {
        webView.destroy()
        super.onDestroy()
    }
}
