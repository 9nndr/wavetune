package com.wavetune.android

import android.app.Application
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Keeps the last crash on disk so the shell can show it and the user can copy it. */
class WaveApp : Application() {

    override fun onCreate() {
        super.onCreate()
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            try {
                writeCrash(throwable)
            } catch (_: Throwable) {
                // never hide the original crash
            }
            previous?.uncaughtException(thread, throwable)
        }
    }

    private fun writeCrash(throwable: Throwable) {
        val stack = StringWriter()
        throwable.printStackTrace(PrintWriter(stack))
        val stamp = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())
        val body = "WaveTune ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})\n" +
            "Android ${android.os.Build.VERSION.RELEASE} (API ${android.os.Build.VERSION.SDK_INT})\n" +
            "Device: ${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}\n" +
            "Time: $stamp\n\n$stack"
        crashFile(this).writeText(body)
    }

    companion object {
        fun crashFile(context: Context): File = File(context.filesDir, "last_crash.txt")

        fun readCrash(context: Context): String {
            val file = crashFile(context)
            return if (file.exists()) file.readText() else ""
        }

        fun clearCrash(context: Context) {
            val file = crashFile(context)
            if (file.exists()) file.delete()
        }

        fun copy(context: Context, text: String) {
            val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            clipboard.setPrimaryClip(ClipData.newPlainText("WaveTune", text))
        }
    }
}
