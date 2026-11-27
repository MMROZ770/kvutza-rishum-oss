package org.kvutza.rishum

import android.app.Activity
import android.app.AlertDialog
import android.app.DownloadManager
import android.app.PendingIntent
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.webkit.CookieManager
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.FileProvider
import org.json.JSONObject
import org.kvutza.rishum.kiosk.Kiosk
import java.io.ByteArrayInputStream
import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * Files: downloads from the site (documents, photos, attachments, a PDF the server makes) and files the page builds itself (Excel,
 * CSV, a PDF). On a phone, or a tablet that is not locked, every one is saved in the device's Downloads folder (MediaStore from
 * Android 10; on Android 8 and 9 the app's own Downloads folder, which needs no permission), and then (APK 1.7.0) a window offers to
 * open or share it with another app. A locked tablet keeps nothing in Downloads (the manager's decision): a PDF goes to a private
 * copy that can only be printed, and anything else is not kept (FileRules.store, FileRules.afterSave).
 */
object Downloads {
    private val pool = Executors.newSingleThreadExecutor()

    /**
     * A file that was saved: its address for another app (MediaStore, or the app's FileProvider on Android 8 and 9). file: the private
     * copy of a PDF in a locked tablet (never handed to another app), which is deleted after printing.
     */
    class Saved(val uri: Uri, val name: String, val mime: String, val file: File? = null)

    fun fromWebView(app: Context, url: String, userAgent: String?, disposition: String?, mime: String?) {
        val name = FileRules.downloadName(disposition, url, mime)
        when {
            url.startsWith("blob:") -> {
                // a link the page made itself, which the app's script (assets/rishum-shim.js) did not catch: it reads it in the page
                val js = "(()=>{const u=${JSONObject.quote(url)},n=${JSONObject.quote(name)};if(window.rishumFiles){window.rishumFiles.download(u,n);return}" +
                    "(async()=>{try{const b=await (await fetch(u)).blob();const r=new FileReader();" +
                    "r.onload=()=>window.RishumNative.saveFile(n,b.type||${JSONObject.quote(mime ?: "")},String(r.result).split(',')[1]||'');r.readAsDataURL(b)}catch(e){}})()})()"
                WebHost.js(js)
            }
            url.startsWith("data:") -> {
                val comma = url.indexOf(',')
                if (comma < 0) return
                val meta = url.substring(5, comma)
                val data = url.substring(comma + 1)
                val type = meta.substringBefore(';').ifEmpty { "application/octet-stream" }
                val bytes = try { if (meta.endsWith(";base64")) Base64.decode(data, Base64.DEFAULT) else Uri.decode(data).toByteArray() } catch (_: Exception) { return }
                save(app, FileRules.safeName(null, type), type, bytes)
            }
            // APK 1.7.0: the site's own files are fetched by the app itself, with the signed-in session's cookie, so they get the same
            // window after saving (and a PDF in a locked tablet can be printed). The cookie goes to the site only.
            // another site's file: the system downloader, as before; in a locked tablet the app fetches it too, without a cookie, since
            // the system downloader would put it in the public Downloads (FileRules.systemDownload)
            url.startsWith("http") && !FileRules.systemDownload(Kiosk.isLocked(app), Config.isOwn(app, Uri.parse(url))) -> {
                Toast.makeText(app, app.getString(R.string.download_started, name), Toast.LENGTH_SHORT).show()
                pool.execute { fetch(app, url, userAgent, disposition, mime) }
            }
            url.startsWith("http") -> system(app, url, userAgent, name, mime)
        }
    }

    /** another site's file on a phone or a tablet that is not locked: the system downloader (with that site's own cookies only) */
    private fun system(app: Context, url: String, userAgent: String?, name: String, mime: String?) {
        val req = DownloadManager.Request(Uri.parse(url))
            .setMimeType(mime)
            .setTitle(name)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
        // no storage permission is asked: on Android 8 and 9 the file goes to the app's own Downloads folder
        if (Build.VERSION.SDK_INT < 29) req.setDestinationInExternalFilesDir(app, Environment.DIRECTORY_DOWNLOADS, name)
        else req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
        CookieManager.getInstance().getCookie(url)?.let { req.addRequestHeader("Cookie", it) }
        userAgent?.let { req.addRequestHeader("User-Agent", it) }
        try {
            app.getSystemService(DownloadManager::class.java).enqueue(req)
            Toast.makeText(app, app.getString(R.string.download_started, name), Toast.LENGTH_SHORT).show()
        } catch (_: Exception) { Toast.makeText(app, R.string.file_failed, Toast.LENGTH_SHORT).show() }
    }

    /**
     * A file the app fetches itself, off the main thread: the site's own (with the signed-in session's cookie, which goes to the site
     * only), or in a locked tablet another site's (without a cookie). Redirects are followed by hand (at most 5); a redirect away from
     * the site goes to the system downloader, except in a locked tablet, where the app follows it itself (FileRules.systemDownload).
     */
    private fun fetch(app: Context, start: String, userAgent: String?, disposition: String?, mime: String?) {
        var url = start
        try {
            repeat(6) {
                val own = Config.isOwn(app, Uri.parse(url))
                val conn = (URL(url).openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = false
                    connectTimeout = 20_000
                    readTimeout = 60_000
                    if (own) CookieManager.getInstance().getCookie(url)?.let { setRequestProperty("Cookie", it) }
                    userAgent?.let { setRequestProperty("User-Agent", it) }
                }
                try {
                    val code = conn.responseCode
                    if (code in 300..399) {
                        val next = conn.getHeaderField("Location")?.let { URL(URL(url), it).toString() } ?: throw IllegalStateException("redirect")
                        if (FileRules.systemDownload(Kiosk.isLocked(app), Config.isOwn(app, Uri.parse(next)))) {
                            Main.post { system(app, next, userAgent, FileRules.downloadName(null, next, mime), mime) }
                            return
                        }
                        url = next
                        return@repeat
                    }
                    if (code != 200) throw IllegalStateException("HTTP $code")
                    val type = FileRules.cleanMime(conn.contentType) ?: FileRules.cleanMime(mime)
                    val name = FileRules.downloadName(conn.getHeaderField("Content-Disposition") ?: disposition, url, type)
                    if (conn.contentLengthLong > FileRules.MAX_DOWNLOAD) throw IllegalStateException("too big")
                    keep(app, name, FileRules.mimeFor(name, type), trusted = true) { conn.inputStream }   // a locked tablet reads no body it will not keep
                    return
                } finally { conn.disconnect() }
            }
            throw IllegalStateException("redirects")
        } catch (_: Exception) {
            Main.post { Toast.makeText(app, R.string.download_failed, Toast.LENGTH_LONG).show() }
        }
    }

    /**
     * Bytes the page sent in one piece (RishumNative.saveFile): an older page, or anyone in the WebView, since this call has no token.
     * Saved in Downloads with a toast only, no window and no notification (and nothing is kept in a locked tablet: FileRules.store).
     */
    fun save(app: Context, name: String, mime: String, bytes: ByteArray) {
        pool.execute { keep(app, name, mime, trusted = false) { ByteArrayInputStream(bytes) } }
    }

    /** A file the page handed over in parts with the script's token (Transfers.kt); the part file is deleted */
    fun saveFile(app: Context, file: File, name: String, mime: String) {
        pool.execute { try { keep(app, name, mime, trusted = true) { file.inputStream() } } finally { file.delete() } }
    }

    /** where the file goes (FileRules.store: Downloads, a private copy to print, or nowhere), then the window; on the pool thread */
    private fun keep(app: Context, name: String, mime: String, trusted: Boolean, input: () -> InputStream) {
        val safe = FileRules.safeName(name, mime)
        val type = FileRules.mimeFor(safe, mime)
        when (FileRules.store(Kiosk.isLocked(app), type, safe, trusted)) {
            FileRules.Store.NONE -> Main.post { Toast.makeText(app, R.string.kiosk_only_pdf, Toast.LENGTH_LONG).show() }
            FileRules.Store.PRIVATE -> announce(app, try { input().use { storePrivate(app, safe, type, it) } } catch (_: Exception) { null }, trusted)
            FileRules.Store.DOWNLOADS -> announce(app, try { input().use { store(app, safe, type, it) } } catch (_: Exception) { null }, trusted)
        }
    }

    /** at most MAX_DOWNLOAD, whatever the server announced */
    private fun limited(input: InputStream) = object : InputStream() {
        var read = 0L
        override fun read(): Int = input.read().also { if (it >= 0 && ++read > FileRules.MAX_DOWNLOAD) throw IllegalStateException("too big") }
        override fun read(b: ByteArray, off: Int, len: Int): Int = input.read(b, off, len).also { if (it > 0) { read += it; if (read > FileRules.MAX_DOWNLOAD) throw IllegalStateException("too big") } }
    }

    // ===== a locked tablet: a PDF to print, in the app's private cache, never in the public Downloads (the manager's decision) =====

    private fun privateDir(app: Context) = File(app.cacheDir, "kiosk-files")

    /** the copy to print; deleted after printing (or when it is not printed), at sign-out, and at the latest after an hour */
    private fun storePrivate(app: Context, name: String, mime: String, input: InputStream): Saved? {
        purgePrivate(app, FileRules.PRIVATE_MAX_AGE_MS)
        val dir = privateDir(app).apply { mkdirs() }
        var n = 0
        var file = File(dir, name)
        while (file.exists() && n < 1000) file = File(dir, FileRules.numbered(name, ++n))
        try { file.outputStream().use { limited(input).copyTo(it) } } catch (_: Exception) { file.delete(); return null }
        Main.later(FileRules.PRIVATE_MAX_AGE_MS + 60_000) { pool.execute { purgePrivate(app, FileRules.PRIVATE_MAX_AGE_MS) } }
        return Saved(Uri.fromFile(file), file.name, mime, file)
    }

    /** the private copies older than that (0: all of them) */
    private fun purgePrivate(app: Context, olderThanMs: Long) {
        val now = System.currentTimeMillis()
        privateDir(app).listFiles()?.forEach { if (olderThanMs <= 0 || now - it.lastModified() > olderThanMs) it.delete() }
    }

    /** sign-out, the code screen, a revoked device (Signin.kt, Revoked.kt): every private copy goes */
    fun dropPrivate(app: Context) = try { purgePrivate(app.applicationContext, 0) } catch (_: Exception) { }

    /** a new start of the app: copies left for more than an hour (the app stopped before it could delete them) */
    fun purgeOld(app: Context) = pool.execute { try { purgePrivate(app.applicationContext, FileRules.PRIVATE_MAX_AGE_MS) } catch (_: Exception) { } }

    /** Writes the stream into Downloads under that name (a second file of the same name gets a number). null: it failed. */
    private fun store(app: Context, name: String, mime: String, input: InputStream): Saved? {
        val limited = limited(input)
        if (Build.VERSION.SDK_INT >= 29) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, name)
                put(MediaStore.Downloads.MIME_TYPE, mime)
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val resolver = app.contentResolver
            val item = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return null
            try {
                resolver.openOutputStream(item)!!.use { limited.copyTo(it) }
                values.clear(); values.put(MediaStore.Downloads.IS_PENDING, 0)
                resolver.update(item, values, null, null)
            } catch (e: Exception) {
                try { resolver.delete(item, null, null) } catch (_: Exception) { }
                return null
            }
            // MediaStore numbers a second file of the same name itself: the name it got
            val shown = try {
                resolver.query(item, arrayOf(MediaStore.Downloads.DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
            } catch (_: Exception) { null }
            return Saved(item, shown ?: name, mime)
        }
        val dir = app.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: File(app.filesDir, "Download")
        dir.mkdirs()
        var n = 0
        var file = File(dir, name)
        while (file.exists() && n < 1000) file = File(dir, FileRules.numbered(name, ++n))
        try { file.outputStream().use { limited.copyTo(it) } } catch (_: Exception) { file.delete(); return null }
        return Saved(FileProvider.getUriForFile(app, "${app.packageName}.files", file), file.name, mime)
    }

    /**
     * After saving (any thread). A phone, or a tablet that is not locked: the notification (as before; not for an installer file) and,
     * while the app is on the screen, the window "open / share". A locked tablet: the private copy of a PDF, and a window with
     * "print" only; a copy that is not printed is deleted when the window closes. A file without the script's token: a toast only.
     */
    private fun announce(app: Context, saved: Saved?, trusted: Boolean) = Main.post {
        if (saved == null) { Toast.makeText(app, R.string.file_failed, Toast.LENGTH_LONG).show(); return@post }
        val private = saved.file != null
        val locked = Kiosk.isLocked(app)
        val offers = if (private) listOf(FileRules.After.PRINT) else FileRules.afterSave(locked, saved.mime, saved.name, trusted)
        if (!private && trusted && FileRules.mayOpenOutside(locked) && !FileRules.isApk(saved.mime, saved.name)) notifySaved(app, saved)
        val act = WebHost.currentActivity()?.takeIf { MainActivity.visible && !it.isFinishing }
        if (act == null || offers.isEmpty()) {
            if (private) { saved.file?.delete(); Toast.makeText(app, R.string.file_failed, Toast.LENGTH_LONG).show() }
            else Toast.makeText(app, app.getString(R.string.file_saved, saved.name), Toast.LENGTH_LONG).show()
            return@post
        }
        savedWindow(act, saved, offers, private)
    }

    private fun savedWindow(act: Activity, s: Saved, offers: List<FileRules.After>, private: Boolean) {
        var printing = false
        val b = AlertDialog.Builder(act)
            .setTitle(if (private) R.string.file_ready_title else R.string.file_saved_title)
            .setMessage(act.getString(if (private) R.string.file_ready_body else R.string.file_saved_body, s.name))
        if (FileRules.After.OPEN in offers) b.setPositiveButton(R.string.file_open) { _, _ -> open(act, s) }
        if (FileRules.After.PRINT in offers) b.setPositiveButton(R.string.file_print) { _, _ -> printing = true; Printing.printPdf(act, s) }
        if (FileRules.After.SHARE in offers) b.setNeutralButton(R.string.file_share) { _, _ -> share(act, s) }
        b.setNegativeButton(R.string.file_close, null)
        // a private copy that is not printed goes now (one that is printed goes when the print dialog is done: Printing.printPdf)
        b.setOnDismissListener { if (private && !printing) s.file?.delete() }
        try { b.show() } catch (_: Exception) {
            if (private) s.file?.delete()
            Toast.makeText(act, act.getString(R.string.file_saved, s.name), Toast.LENGTH_LONG).show()
        }
    }

    /** another app shows the file (the system's chooser); never in a locked tablet */
    private fun open(act: Activity, s: Saved) {
        if (!FileRules.mayOpenOutside(Kiosk.isLocked(act))) return
        val view = Intent(Intent.ACTION_VIEW).setDataAndType(s.uri, s.mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        start(act, Intent.createChooser(view, s.name))
    }

    /** the system's share sheet (WhatsApp, mail, Drive); never in a locked tablet */
    private fun share(act: Activity, s: Saved) {
        if (!FileRules.mayOpenOutside(Kiosk.isLocked(act))) return
        val send = Intent(Intent.ACTION_SEND).setType(s.mime).putExtra(Intent.EXTRA_STREAM, s.uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION).apply { clipData = ClipData.newRawUri(s.name, s.uri) }
        start(act, Intent.createChooser(send, s.name))
    }

    private fun start(act: Activity, chooser: Intent) {
        try { act.startActivity(chooser) }
        catch (_: ActivityNotFoundException) { Toast.makeText(act, R.string.file_no_app, Toast.LENGTH_LONG).show() }
        catch (_: Exception) { Toast.makeText(act, R.string.file_no_app, Toast.LENGTH_LONG).show() }
    }

    private fun notifySaved(app: Context, s: Saved) {
        val open = Intent(Intent.ACTION_VIEW).setDataAndType(s.uri, s.mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        val pi = PendingIntent.getActivity(app, s.name.hashCode(), Intent.createChooser(open, s.name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        try {
            NotificationManagerCompat.from(app).notify(s.name.hashCode(), NotificationCompat.Builder(app, Notifier.CH_FILES)
                .setSmallIcon(R.drawable.ic_stat_ok).setContentTitle(s.name).setContentText(app.getString(R.string.file_saved, s.name))
                .setContentIntent(pi).setAutoCancel(true).build())
        } catch (_: SecurityException) { }
    }
}
