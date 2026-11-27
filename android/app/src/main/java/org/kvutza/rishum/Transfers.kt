package org.kvutza.rishum

import android.content.Context
import android.util.Base64
import android.widget.Toast
import java.io.File
import java.io.FileOutputStream
import java.security.SecureRandom

/**
 * APK 1.7.0: a file the page hands over in parts (assets/rishum-shim.js: RishumNative.fileBegin, fileChunk, fileEnd, fileAbort),
 * a download (a blob: or data: link, or a file the page built) or a copy of a document to print. The parts go into a file in the
 * app's own cache (cache/transfer), never in the page's reach, and the file is deleted once it was saved or printed, or dropped.
 * The size is announced at the start and checked on every part (FileRules.meta: at most 64MB for a download, 32MB to print).
 */
object Transfers {
    private class Open(val meta: FileRules.Meta, val file: File, val started: Long) { var written = 0L }

    private val open = HashMap<String, Open>()
    private val random = SecureRandom()

    private fun dir(app: Context) = File(app.cacheDir, "transfer").apply { mkdirs() }

    /**
     * The id of the new handover, or "" when it is refused (FileRules.admit: too big, too many open at once, or not a handover); a
     * refusal says why in a toast, since the page's own code (ui.mjs, xlsx.mjs) shows nothing then.
     */
    @Synchronized
    fun begin(app: Context, metaJson: String): String {
        val now = System.currentTimeMillis()
        open.entries.removeAll { (_, t) -> (now - t.started > FileRules.STALE_MS).also { stale -> if (stale) t.file.delete() } }
        // left from an app that was stopped in the middle: only what is old (a file that ended a moment ago may still wait to be saved)
        dir(app).listFiles()?.forEach { f -> if (now - f.lastModified() > FileRules.STALE_MS) f.delete() }
        val admit = FileRules.admit(metaJson, open.size)
        val meta = admit.meta ?: run { refused(app, admit.refusal); return "" }
        val id = ByteArray(12).also { random.nextBytes(it) }.joinToString("") { "%02x".format(it) }
        val file = File(dir(app), id)
        return try { file.writeBytes(ByteArray(0)); open[id] = Open(meta, file, now); id } catch (_: Exception) { refused(app, FileRules.Refusal.BAD); "" }
    }

    private fun refused(app: Context, why: FileRules.Refusal?) = Main.post {
        Toast.makeText(app, when (why) {
            FileRules.Refusal.TOO_BIG -> R.string.file_too_big
            FileRules.Refusal.BUSY -> R.string.file_busy
            else -> R.string.file_failed
        }, Toast.LENGTH_LONG).show()
    }

    /** one part (base64); false drops the whole handover (unknown id, bad base64, more than was announced) */
    @Synchronized
    fun chunk(id: String, base64: String): Boolean {
        val t = open[id] ?: return false
        val bytes = try { Base64.decode(base64, Base64.DEFAULT) } catch (_: Exception) { drop(id); return false }
        if (t.written + bytes.size > t.meta.size) { drop(id); return false }
        return try {
            FileOutputStream(t.file, true).use { it.write(bytes) }
            t.written += bytes.size
            true
        } catch (_: Exception) { drop(id); false }
    }

    /** the last part came: a download is saved (off the main thread), a copy to print goes to the print dialog */
    fun end(app: Context, id: String): Boolean {
        val t = synchronized(this) { open.remove(id) } ?: return false
        if (t.written != t.meta.size) { t.file.delete(); return false }
        when (t.meta.purpose) {
            FileRules.PURPOSE_PRINT -> Main.post { Printing.printCopy(app, t.file, t.meta) }
            else -> Downloads.saveFile(app, t.file, t.meta.name, t.meta.mime)
        }
        return true
    }

    @Synchronized
    fun abort(id: String) = drop(id)

    private fun drop(id: String) { open.remove(id)?.file?.delete() }
}
