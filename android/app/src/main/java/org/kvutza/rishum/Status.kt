package org.kvutza.rishum

import android.content.Context
import org.json.JSONObject
import java.util.concurrent.CopyOnWriteArrayList

/** The state of the attendance queue and the connection, as the notification, the icon number and the widget show it. */
data class SyncStatus(
    val title: String,
    val body: String,
    val tone: String,          // ok | busy | offline | error (the same four as the site's notification icons)
    val waiting: Int,          // marks saved on the device that the server has not stored yet
    val pending: Int,          // of them, not sent yet
    val done: Int,
    val total: Int,
    val online: Boolean,
    val error: String?,
    val at: Long,
) {
    val firstLine: String get() = body.substringBefore('\n')

    fun toJson(): JSONObject = JSONObject().put("title", title).put("body", body).put("tone", tone).put("waiting", waiting)
        .put("pending", pending).put("done", done).put("total", total).put("online", online).put("error", error ?: JSONObject.NULL).put("at", at)

    companion object {
        fun fromJson(o: JSONObject, at: Long = System.currentTimeMillis()) = SyncStatus(
            title = o.optString("title"), body = o.optString("body"), tone = o.optString("tone", "ok"),
            waiting = o.optInt("waiting"), pending = o.optInt("pending"), done = o.optInt("done"), total = o.optInt("total"),
            online = o.optBoolean("online", true), error = o.optString("error").takeIf { o.has("error") && !o.isNull("error") && it.isNotEmpty() },
            at = o.optLong("at", at),
        )
    }
}

/**
 * The same wording as statusText() in public/status-note.mjs. Normally the site sends the text itself; this copy is used
 * only when the app learns something first (the network dropped while the page is busy, or the page is not loaded at all).
 */
object Texts {
    /** the site's text bar (twelve thin blocks and a percentage); the app's notification and widget draw a real bar instead */
    fun greenBar(done: Int, total: Int): String {
        val ratio = if (total > 0) minOf(1.0, done.toDouble() / total) else 0.0
        val n = Math.round(ratio * 12).toInt()
        return "▰".repeat(n) + "▱".repeat(12 - n) + "  " + Math.round(ratio * 100) + "%"
    }

    fun of(online: Boolean, pending: Int, waiting: Int, batchTotal: Int, error: String?, syncedCount: Int): Triple<String, String, String> = when {
        error != null -> Triple("שגיאה ברישום הנוכחות", "נא לפנות למנהל המערכת. קוד שגיאה $error · $waiting רישומים שמורים במכשיר", "error")
        !online -> Triple("רישום במצב אופליין", "$waiting רישומים ממתינים לחיבור. הם יסונכרנו לבד כשהאינטרנט יחזור.", "offline")
        pending > 0 -> {
            val total = maxOf(batchTotal, pending)
            val done = total - pending
            Triple("מסנכרן רישומים…", "$done מתוך $total רישומים סונכרנו\n${greenBar(done, total)}", "busy")
        }
        syncedCount > 0 -> Triple("הרישומים סונכרנו", "$syncedCount מתוך $syncedCount רישומים סונכרנו\n${greenBar(1, 1)}", "ok")
        else -> Triple("מערכת הרישום מחוברת", "0 רישומים ממתינים. כל הרישומים מעודכנים.", "ok")
    }
}

/**
 * APK 1.6.2 (the phone test, logcat): the page reports its state every few seconds (its live channel), and every report posted the
 * notification again: every 4 seconds while a mark waited. Now the notification is posted only when what it shows changes: the
 * title, the line, the tone (its icon), the number on the icon, the progress, and whether "שליחה עכשיו" is offered. The time of
 * the report is not part of it. Pure (JVM tests).
 */
internal object NoteKey {
    fun of(s: SyncStatus, line: String): String = listOf(
        s.title, line, s.tone, s.waiting,
        if (s.tone == "busy" && s.total > 0) "${s.done.coerceIn(0, s.total)}/${s.total}" else "",
        s.waiting > 0 && s.online,
    ).joinToString("")
}

object Status {
    @Volatile var current: SyncStatus = SyncStatus("מערכת הרישום מחוברת", "0 רישומים ממתינים. כל הרישומים מעודכנים.", "ok", 0, 0, 0, 0, true, null, 0)
        private set
    /** the last time the site itself reported (a report from the page always wins over the app's own guess) */
    @Volatile var lastFromWeb: Long = 0
        private set
    private val listeners = CopyOnWriteArrayList<(SyncStatus) -> Unit>()

    fun listen(fn: (SyncStatus) -> Unit) { listeners += fn }
    fun unlisten(fn: (SyncStatus) -> Unit) { listeners -= fn }

    fun load(ctx: Context) {
        val raw = Prefs.of(ctx).getString("status", null) ?: return
        try { current = SyncStatus.fromJson(JSONObject(raw)).copy(online = Net.online) } catch (_: Exception) { }
    }

    /** The site reported (window.RishumNative.setStatus): its text is used as is. */
    fun fromWeb(ctx: Context, o: JSONObject) {
        lastFromWeb = System.currentTimeMillis()
        set(ctx, SyncStatus.fromJson(o, lastFromWeb).copy(at = lastFromWeb))
    }

    /** The simple form (window.RishumNative.setPending): the text is built here, in the site's wording. */
    fun fromCounts(ctx: Context, waiting: Int, done: Int, total: Int) {
        lastFromWeb = System.currentTimeMillis()
        val pending = maxOf(0, total - done).coerceAtMost(waiting)
        val (title, body, tone) = Texts.of(Net.online, pending, waiting, total, null, 0)
        set(ctx, SyncStatus(title, body, tone, waiting, pending, done, total, Net.online, null, lastFromWeb))
    }

    /** The app saw the connection change before the page did: show it at once, with the counts the page reported last. */
    fun networkChanged(ctx: Context, online: Boolean) {
        val c = current
        if (c.online == online) return
        val (title, body, tone) = Texts.of(online, c.pending, c.waiting, c.total, null, 0)
        set(ctx, c.copy(title = title, body = body, tone = tone, online = online, error = null, at = System.currentTimeMillis()))
    }

    /** APK 1.6.2: the device was revoked and the page's data deleted with its queue (Revoked.kt): nothing waits any more */
    fun reset(ctx: Context) {
        val (title, body, tone) = Texts.of(Net.online, 0, 0, 0, null, 0)
        set(ctx, SyncStatus(title, body, tone, 0, 0, 0, 0, Net.online, null, System.currentTimeMillis()))
    }

    private fun set(ctx: Context, s: SyncStatus) {
        current = s
        Prefs.of(ctx).edit().putString("status", s.toJson().toString()).apply()
        Main.post { for (l in listeners) try { l(s) } catch (_: Exception) { } }
    }
}
