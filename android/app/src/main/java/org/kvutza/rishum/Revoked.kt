package org.kvutza.rishum

import android.content.Context
import org.json.JSONObject
import org.kvutza.rishum.kiosk.NativeKey
import org.kvutza.rishum.kiosk.SharedWifi
import org.kvutza.rishum.kiosk.Wifi
import org.kvutza.rishum.kiosk.WifiVault
import org.kvutza.rishum.widget.Widgets
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * APK 1.6.2 (HANDOFF 4.2, docs/decisions.md "מחיקת משתמש"): a device revoked on the site deletes what it keeps. Both editions.
 *
 * - When: only when the server says so in so many words: HTTP 200 and `{ known: true, revoked: true }` to the device's report
 *   (RevokeRule.isRevoked). A network error, a 401, a 5xx, or "unknown" (a device the server does not know) delete nothing.
 * - Also when the page dropped its device (its /api/me said "revoked" or "unknown", and it called setDevice with nothing): the
 *   app asks the server once about the old id, with an ordinary signed report (Heartbeat.report, about Revoked.pendingCheck), and
 *   deletes only if the answer is "revoked".
 * - First it sends (the user's decision): the server still takes a mark signed before the revocation (src/marks.mjs), so the
 *   page is asked to send its queue (WebHost.sync; a page that is not loaded is loaded without a screen), and the wipe waits until
 *   nothing waits, for a minute at most (RevokeRule.SEND_FIRST_MS).
 * - No network: when the wait ends because the app saw no network for a few seconds (RevokeRule.OFFLINE_MS), nothing is reported
 *   and nothing is deleted in this round (RevokeRule.afterWait): the next report with a network hears "revoked" again and starts
 *   over, sending first. (Reporting at once would let a network that came back that very moment delete the queue unsent.)
 * - The safety net: a day after "revoked" was first heard for this id (RevokeRule.WIPE_ANYWAY_MS) the data goes even without the
 *   report (a lost device must not keep it for ever): when the report is not taken, or when the wait ended without a network.
 *   Then the number lost is not in the audit log.
 * - Then it reports: one more signed report with `wipe: { waiting }`, how many updates are still on the device unsent; the server
 *   keeps it in the audit log (device.wipe). Any 200 to it, and the data goes. No 200: nothing now; the next report starts over.
 * - Registered again meanwhile (a weak network makes the wait long): when the device's number in the app is a new one, not empty
 *   and not the revoked one (RevokeRule.sameDevice), nothing is reported or deleted: the new registration is in use, and deleting
 *   the page's data would leave its row on the server with no key behind it. Checked after the wait and again right before the wipe.
 * - The wipe is marked done only at its end (the page's storage and cookies gone: WebHost.wipe calls back). It is marked as begun
 *   first (WIPING, written at once, with the number of the try), so a wipe cut short (an exception, the cookie manager silent for
 *   10 seconds, or the process died) starts again with the next report and when the app starts (resumeCutWipe).
 * - APK 1.7.0: at most RevokeRule.MAX_TRIES tries, each counted as it begins (also one the process died in: before, the limit was
 *   checked only at the end of a try, and a try that never ended started again for ever). After the last one the wipe is over
 *   unfinished: no "deleted" message, and one more signed report says so (`wipe: { waiting, incomplete: true }`, kept on the
 *   server as device.wipe_incomplete), sent again with each report until the server takes it.
 * - APK 1.7.0: the message is the edition's (Edition.wiped): on a phone a window that stays until "הבנתי" (a Samsung toast shows
 *   two lines and cut it), on a tablet the toast as before.
 * - What goes: the personal codes list and its sessions (signin/Logins.kt), the Wi-Fi passwords the app knows and their reveal log
 *   (WifiVault), the queue of networks to share (SharedWifi), the page's data (IndexedDB with the device key and the queue,
 *   localStorage, the service worker and its caches, cookies, the HTTP cache: WebHost.wipe), the dashboard widget's numbers,
 *   the Bluetooth mesh's store and certificate (APK 1.7.0, mesh/Mesh.kt), and the device's number. The page then opens fresh, at its sign-in. A short message says it, with the number lost.
 * - What stays: the kiosk lock of a managed tablet, the networks in Android's own settings, the app's report key (a new
 *   registration binds it again). The revoked id is remembered, so a page still holding it cannot hand it back.
 */
object Revoked {
    private const val SEEN_AT = "revokedSeenAt"         // when "revoked" was first heard for SEEN_ID (the wipe report may fail)
    private const val SEEN_ID = "revokedSeenId"         // the id it was heard for: a later registration's revocation starts afresh
    private const val CHECK = "revokeCheck"             // an id the page dropped: asked about once (Heartbeat.report)
    private const val GONE = "revokedIds"               // ids already wiped (or replaced): never taken back from the page
    private const val WIPING = "revokedWiping"          // "<id>|<waiting>|<tries>": a wipe begun and not ended (resumeCutWipe)
    private const val INCOMPLETE = "revokedIncomplete"  // "<id>|<waiting>": a wipe over unfinished, not yet told to the server
    private const val POLL_MS = 500L
    private const val ASK_EVERY_MS = 10_000L            // the page is asked to send again every few seconds while marks wait
    private val io = Executors.newSingleThreadExecutor()
    private val busy = java.util.concurrent.atomic.AtomicBoolean(false)    // one sending-and-wipe at a time (reports come from several threads)

    /** an id this app wiped, or is wiping (Bridge.setDevice keeps it out; a report about it starts nothing) */
    fun wasWiped(ctx: Context, deviceId: String): Boolean {
        val p = Prefs.of(ctx)
        return RevokeRule.isWiped(p.getString(GONE, ""), p.getString(WIPING, null), deviceId)
    }

    /** the page dropped its device (setDevice with nothing): ask the server about the old id with the next report */
    fun checkLater(ctx: Context, oldId: String) {
        if (oldId.isEmpty() || wasWiped(ctx, oldId)) return
        Prefs.of(ctx).edit().putString(CHECK, oldId).apply()
    }

    /** the id to ask about (Heartbeat.report, when the device has no number of its own any more), or null */
    fun pendingCheck(ctx: Context): String? = Prefs.of(ctx).getString(CHECK, null)?.takeIf { it.isNotEmpty() && !wasWiped(ctx, it) }

    /** the server answered about the id asked about, and it was not "revoked": nothing to delete, and no need to ask again */
    fun checked(ctx: Context, deviceId: String) {
        val p = Prefs.of(ctx)
        val e = p.edit()
        if (p.getString(CHECK, null) == deviceId) e.remove(CHECK)
        if (p.getString(SEEN_ID, null) == deviceId) e.remove(SEEN_AT).remove(SEEN_ID)
        e.apply()
    }

    /**
     * APK 1.6.2: an ordinary answer (not "revoked") to the device's own report: whatever "revoked" was heard before (for an older
     * registration, before it was registered again) is over, so a later revocation waits for its own wipe report again.
     */
    fun inUse(ctx: Context) {
        val p = Prefs.of(ctx)
        if (p.contains(SEEN_AT) || p.contains(SEEN_ID)) p.edit().remove(SEEN_AT).remove(SEEN_ID).apply()
    }

    /**
     * At the app's start (RishumApp) and with every report (Heartbeat.report): a wipe cut short (an exception in it, or the process
     * died) starts again; the decision was made already. Nothing when no wipe is open, or while one is running.
     */
    fun resumeCutWipe(ctx: Context) {
        val app = ctx.applicationContext
        val cut = RevokeRule.parseWiping(Prefs.of(app).getString(WIPING, null)) ?: return
        if (!busy.compareAndSet(false, true)) return
        Main.post { wipe(app, cut.deviceId, cut.waiting) { busy.set(false) } }
    }

    /**
     * APK 1.7.0: tells the server that the wipe ended unfinished (`wipe: { waiting, incomplete: true }`, signed), and forgets it once
     * the server took it (any 200). done: after the try, whatever happened (the phone's job keeps its network until then).
     */
    fun reportIncomplete(ctx: Context, done: (() -> Unit)? = null) {
        val app = ctx.applicationContext
        val mark = RevokeRule.parseWiping(Prefs.of(app).getString(INCOMPLETE, null))
        if (mark == null || !Net.usable || !reportingIncomplete.compareAndSet(false, true)) { done?.invoke(); return }
        io.execute {
            try {
                val status = reportWipe(app, mark.deviceId, mark.waiting, incomplete = true)
                val p = Prefs.of(app)
                if (status == 200 && p.getString(INCOMPLETE, null)?.let { RevokeRule.parseWiping(it)?.deviceId } == mark.deviceId) p.edit().remove(INCOMPLETE).apply()
            } finally { reportingIncomplete.set(false); done?.invoke() }
        }
    }
    private val reportingIncomplete = java.util.concurrent.atomic.AtomicBoolean(false)

    /**
     * The server said "revoked" for this device (RevokeRule.isRevoked): send what waits, report what is still unsent, then delete.
     * Called off the main thread. done: once it is over, whatever happened (the phone's HeartbeatJob keeps running until then).
     */
    fun onRevoked(ctx: Context, deviceId: String, done: (() -> Unit)? = null) {
        val app = ctx.applicationContext
        if (deviceId.isEmpty() || wasWiped(app, deviceId) || !busy.compareAndSet(false, true)) { done?.invoke(); return }
        val p = Prefs.of(app)
        val firstSeen = RevokeRule.firstSeen(p.getString(SEEN_ID, null), p.getLong(SEEN_AT, 0), deviceId, System.currentTimeMillis())
        p.edit().putString(SEEN_ID, deviceId).putLong(SEEN_AT, firstSeen)
            .remove("pin").apply()                      // the local release code goes at once, as before 1.6.2
        val finished = { busy.set(false); done?.invoke(); Unit }
        Main.post { sendFirst(app) { wait -> afterSending(app, deviceId, firstSeen, wait, finished) } }
    }

    /**
     * On the main thread: the page is asked to send its queue (loaded without a screen when it is not there), and `then` runs once
     * nothing waits, after a minute at most, or after a few seconds without a network (RevokeRule.waitOutcome says which). The count
     * is the page's own (Status, reported by the page with every change); a mark the server refused (signed after the revocation)
     * is not counted as waiting.
     */
    private fun sendFirst(app: Context, then: (RevokeRule.Wait) -> Unit) {
        val started = System.currentTimeMillis()
        var offlineSince = 0L
        var askedAt = -ASK_EVERY_MS
        fun check() {
            val now = System.currentTimeMillis()
            // APK 1.7.0: a network the phone's job holds counts too (Net.usable), whatever the app's own view says
            if (Net.usable) offlineSince = 0L else if (offlineSince == 0L) offlineSince = now
            val wait = RevokeRule.waitOutcome(Status.current.waiting, now - started, if (offlineSince == 0L) 0L else now - offlineSince)
            if (wait != null) { then(wait); return }
            if (Net.usable && now - askedAt >= ASK_EVERY_MS) { askedAt = now; WebHost.sync(app, loadIfMissing = true) }
            Main.later(POLL_MS) { check() }
        }
        check()
    }

    /** on the main thread, after the wait: the wipe report (off the main thread), then the wipe; or nothing in this round */
    private fun afterSending(app: Context, deviceId: String, firstSeen: Long, wait: RevokeRule.Wait, finished: () -> Unit) {
        if (!RevokeRule.sameDevice(Prefs.of(app).getString("deviceId", null), deviceId)) { replaced(app, deviceId); finished(); return }
        when (RevokeRule.afterWait(wait, firstSeen, System.currentTimeMillis())) {
            RevokeRule.Step.LATER -> finished()         // no network: nothing is reported or deleted now; the next report starts over
            RevokeRule.Step.WIPE_UNREPORTED -> wipe(app, deviceId, Status.current.waiting, finished)     // a day already: the safety net
            RevokeRule.Step.REPORT -> {
                val waiting = Status.current.waiting
                io.execute {
                    val status = reportWipe(app, deviceId, waiting)
                    val go = RevokeRule.wipeNow(status, firstSeen, System.currentTimeMillis())
                    Main.post { if (go) wipe(app, deviceId, waiting, finished) else finished() }
                }
            }
        }
    }

    /**
     * The device was registered again while the revoked one waited (a new number from the page): nothing is deleted. The old id is
     * remembered as done with (it is revoked on the server for good), so it is neither asked about nor taken back from a page.
     */
    private fun replaced(app: Context, deviceId: String) {
        val p = Prefs.of(app)
        val e = p.edit().putString(GONE, RevokeRule.remember(p.getString(GONE, ""), deviceId))
        if (p.getString(SEEN_ID, null) == deviceId) e.remove(SEEN_AT).remove(SEEN_ID)
        if (p.getString(CHECK, null) == deviceId) e.remove(CHECK)
        e.apply()
    }

    /**
     * The signed report of what is about to be lost; the HTTP status (0: no connection). incomplete (APK 1.7.0): the wipe ended
     * unfinished after its last try (some of the data may still be on the device).
     */
    private fun reportWipe(app: Context, deviceId: String, waiting: Int, incomplete: Boolean = false): Int = try {
        val base = Config.baseUrl(app)
        val wipe = JSONObject().put("waiting", waiting).apply { if (incomplete) put("incomplete", true) }
        val payload = JSONObject().put("deviceId", deviceId).put("info", Bridge.deviceInfo(app)).put("wipe", wipe)
            .apply { if (BuildConfig.PHONE) put("kind", "phone") }.toString()
        val ts = System.currentTimeMillis()
        val signature = NativeKey.sign("rishum-native|$deviceId|$ts|$payload")
        val body = JSONObject().put("deviceId", deviceId).put("ts", ts).put("payload", payload).put("signature", signature ?: JSONObject.NULL).toString()
        // APK 1.7.0: through the network Android gave the phone's job, while it holds one (otherwise the default, as before)
        val c = Net.open(URL("$base/api/devices/native")) as HttpURLConnection
        c.requestMethod = "POST"
        c.connectTimeout = 10_000
        c.readTimeout = 10_000
        c.doOutput = true
        c.setRequestProperty("Content-Type", "application/json")
        c.setRequestProperty("Origin", base)
        c.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
        val code = c.responseCode
        c.disconnect()
        code
    } catch (_: Exception) { 0 }

    /**
     * On the main thread: everything the device kept goes; the page opens fresh. Marked as begun first (WIPING, written to disk at
     * once, with the number of this try), and as done (GONE) only when every part went and the page's storage and cookies are gone
     * (WebHost.wipe calls back). A part that throws, or a cookie manager silent for 10 seconds, does not stop the others; the wipe
     * then stays open (WIPING) and starts again with the next report or start (resumeCutWipe), as one the process died in the
     * middle of. APK 1.7.0: each try is counted as it begins; after MAX_TRIES the wipe is over unfinished (overUnfinished).
     * finished: once it is over, whatever happened.
     */
    private fun wipe(app: Context, deviceId: String, waiting: Int, finished: () -> Unit) {
        val p = Prefs.of(app)
        // registered again in the moment since the wait ended: the new registration stays (afterSending checks it first too)
        if (!RevokeRule.sameDevice(p.getString("deviceId", null), deviceId)) { p.edit().remove(WIPING).apply(); replaced(app, deviceId); finished(); return }
        // the how-manieth try of this wipe, counted as it begins (the tries before it began and did not finish the wipe, also one the
        // process died in). MAX_TRIES began already: no more (a part that always throws, or kills the process, must not reload the
        // page with every report for ever): over unfinished
        val begun = RevokeRule.parseWiping(p.getString(WIPING, null))?.takeIf { it.deviceId == deviceId }?.tries ?: 0
        val tries = RevokeRule.nextTry(begun) ?: run { overUnfinished(app, deviceId, waiting, finished); return }
        var whole = true
        fun part(block: () -> Unit) { try { block() } catch (_: Exception) { whole = false } }
        part {
            p.edit().putString(WIPING, RevokeRule.wipingMarker(deviceId, waiting, tries))
                .remove("deviceId").remove("deviceLabel").remove("pin").remove("reportedAt")
                .remove("dashboard").remove("dashboardAt").remove("dashboardError")
                .remove("integrityOkAt").remove("integrityTriedAt").commit()
        }
        part { org.kvutza.rishum.signin.Signin.wipe(app) }  // the codes list, its sessions, who was in
        part { Wifi.closeSecrets() }
        part { WifiVault.clear(app) }
        part { SharedWifi.clear(app) }
        part { org.kvutza.rishum.mesh.Mesh.wipe(app) }      // APK 1.7.0: the mesh's store, the certificate, the peers (a phone)
        part { Downloads.dropPrivate(app) }                 // APK 1.7.0: a locked tablet's PDF copies to print
        part { Status.reset(app) }                          // the queue was in the page's data: nothing waits now
        part { Widgets.showDashboard(app) }
        try {
            WebHost.wipe(app) { cookiesGone ->
                var handed = false
                try {
                    when (RevokeRule.wipeEnd(whole && cookiesGone, tries)) {
                        RevokeRule.WipeEnd.DONE -> {
                            p.edit().putString(GONE, RevokeRule.remember(p.getString(GONE, ""), deviceId)).remove(WIPING)
                                .remove(SEEN_AT).remove(SEEN_ID).remove(CHECK).apply()
                            val text = if (waiting > 0) app.resources.getQuantityString(R.plurals.revoked_wiped_lost, waiting, waiting) else app.getString(R.string.revoked_wiped)
                            Edition.wiped(app, text)        // APK 1.7.0: a phone shows a window until "הבנתי"; a tablet the toast
                        }
                        RevokeRule.WipeEnd.INCOMPLETE -> { handed = true; overUnfinished(app, deviceId, waiting, finished) }
                        RevokeRule.WipeEnd.AGAIN -> { }     // WIPING stays: the next report or start tries again
                    }
                } finally { if (!handed) finished() }
            }
        } catch (_: Exception) { finished() }           // WIPING stays: the next report goes on with it
    }

    /**
     * APK 1.7.0, main thread: the last try did not finish the wipe (or the tries before it never ended). It is over: the id is done
     * with (the page cannot hand it back, no try starts again), no "deleted" message (some of the data may still be on the device),
     * and the server hears of it (reportIncomplete; again with each report until it takes it). finished: after that try.
     */
    private fun overUnfinished(app: Context, deviceId: String, waiting: Int, finished: () -> Unit) {
        val p = Prefs.of(app)
        android.util.Log.w("RishumWipe", "the wipe of a revoked device did not finish after ${RevokeRule.MAX_TRIES} tries")
        p.edit().putString(GONE, RevokeRule.remember(p.getString(GONE, ""), deviceId)).remove(WIPING)
            .remove(SEEN_AT).remove(SEEN_ID).remove(CHECK)
            .putString(INCOMPLETE, RevokeRule.wipingMarker(deviceId, waiting)).commit()
        reportIncomplete(app) { Main.post { finished() } }
    }
}

/** APK 1.6.2: when a device deletes its data (Revoked). Pure (JVM tests). */
internal object RevokeRule {
    /** no 200 to the wipe report for this long since the device was first heard revoked: the data goes anyway */
    const val WIPE_ANYWAY_MS = 24 * 3_600_000L
    /** the user's decision: before the wipe, the queue is sent; the wipe waits for it this long at most */
    const val SEND_FIRST_MS = 60_000L
    /** without a network (as the app sees it) this long, the wait ends: nothing can go out (a moment's drop does not end it) */
    const val OFFLINE_MS = 5_000L

    /** how the wait before the wipe ended */
    enum class Wait { SENT, TIME_UP, OFFLINE }
    /** what comes after it */
    enum class Step { REPORT, WIPE_UNREPORTED, LATER }

    /**
     * Only an answer that says so: HTTP 200 and a JSON object with known: true and revoked: true (both real booleans).
     * Not a network error (0), not a 401 or 403 (a session, not the device), not a 5xx, not { known: false } (unknown device).
     */
    fun isRevoked(status: Int, body: String?): Boolean {
        if (status != 200 || body.isNullOrEmpty()) return false
        val o = try { JSONObject(body) } catch (_: Exception) { return false }
        return o.opt("known") == true && o.opt("revoked") == true
    }

    /**
     * While the queue is sent before the wipe: null (go on waiting), or how it ended: nothing waits (SENT), OFFLINE_MS without a
     * network (OFFLINE, also when the minute is up then), or SEND_FIRST_MS with the network there (TIME_UP).
     */
    fun waitOutcome(waiting: Int, elapsedMs: Long, offlineMs: Long): Wait? = when {
        waiting <= 0 -> Wait.SENT
        offlineMs >= OFFLINE_MS -> Wait.OFFLINE
        elapsedMs >= SEND_FIRST_MS -> Wait.TIME_UP
        else -> null
    }

    /**
     * After the wait: the wipe report (and then the wipe if it is taken), or, when the wait ended without a network, nothing in this
     * round (LATER: the next report with a network starts over, sending first), unless a day passed since "revoked" was first heard
     * (WIPE_UNREPORTED: the safety net, without the report).
     */
    fun afterWait(wait: Wait, firstSeenAt: Long, now: Long): Step = when {
        wait != Wait.OFFLINE -> Step.REPORT
        firstSeenAt > 0 && now - firstSeenAt >= WIPE_ANYWAY_MS -> Step.WIPE_UNREPORTED
        else -> Step.LATER
    }

    /**
     * When "revoked" was first heard for this id: the time kept, when it was kept for this same id; otherwise now. (A device
     * registered again and revoked again does not inherit the old registration's time, and so waits for its own wipe report.)
     */
    fun firstSeen(seenId: String?, seenAt: Long, deviceId: String, now: Long): Long =
        if (seenId == deviceId && seenAt > 0) seenAt else now

    /** the app's number is still the revoked one, or the page dropped it (empty): the wipe may go on. A new number: it may not. */
    fun sameDevice(current: String?, revoked: String): Boolean = current.isNullOrEmpty() || current == revoked

    /** the list of ids done with (comma separated, the last 20), with this one added once */
    fun remember(list: String?, deviceId: String): String =
        ((list ?: "").split(',').filter { it.isNotEmpty() && it != deviceId } + deviceId).takeLast(20).joinToString(",")

    /**
     * a wipe that throws in a part (or whose cookie manager is silent, or whose process dies) is tried this many times in all (again
     * with the next report or start), then it is over unfinished (APK 1.7.0: no "deleted" message, and the server hears of it)
     */
    const val MAX_TRIES = 3

    /** APK 1.7.0: how a try of the wipe ended */
    enum class WipeEnd { DONE, AGAIN, INCOMPLETE }

    /**
     * APK 1.7.0: at the start of a try, from the tries that began before it (counted as each began, also one the process died in):
     * this try's number, or null when MAX_TRIES began already (the wipe is over unfinished; no more tries). Before, the limit was
     * checked only at the end of a try, so a try that never ended started again for ever.
     */
    fun nextTry(triesBegun: Int): Int? = if (triesBegun >= MAX_TRIES) null else triesBegun.coerceAtLeast(0) + 1

    /**
     * APK 1.7.0: at the end of a try: DONE when every part went (the "deleted" message); otherwise AGAIN with the next report, or
     * INCOMPLETE after the last try (before, that was marked done with the "deleted" message, though some of it was not deleted)
     */
    fun wipeEnd(whole: Boolean, tries: Int): WipeEnd = when {
        whole -> WipeEnd.DONE
        tries >= MAX_TRIES -> WipeEnd.INCOMPLETE
        else -> WipeEnd.AGAIN
    }

    /** a wipe begun and not ended: the id, the number lost (for the message), and which try this is */
    data class WipeMark(val deviceId: String, val waiting: Int, val tries: Int)

    /** a wipe begun: "<id>|<waiting>|<tries>" (kept until its end) */
    fun wipingMarker(deviceId: String, waiting: Int, tries: Int = 1): String = "$deviceId|${waiting.coerceAtLeast(0)}|${tries.coerceAtLeast(1)}"

    /** a wipe begun and not ended, or null */
    fun parseWiping(marker: String?): WipeMark? {
        val parts = marker?.split('|') ?: return null
        val id = parts.getOrNull(0)?.takeIf { it.isNotEmpty() } ?: return null
        return WipeMark(id, parts.getOrNull(1)?.toIntOrNull()?.coerceAtLeast(0) ?: 0, parts.getOrNull(2)?.toIntOrNull()?.coerceAtLeast(1) ?: 1)
    }

    /** this id was wiped (in the list), or its wipe began and has not ended: the page may not hand it back, nothing starts again */
    fun isWiped(gone: String?, wiping: String?, deviceId: String): Boolean = deviceId.isNotEmpty() &&
        ((gone ?: "").split(',').contains(deviceId) || parseWiping(wiping)?.deviceId == deviceId)

    /** after the wipe report: delete when the server took it (any 200), or when it has not for a day since "revoked" was heard */
    fun wipeNow(reportStatus: Int, firstSeenAt: Long, now: Long): Boolean =
        reportStatus == 200 || (firstSeenAt > 0 && now - firstSeenAt >= WIPE_ANYWAY_MS)
}
