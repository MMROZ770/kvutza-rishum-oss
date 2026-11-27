package org.kvutza.rishum.mesh

import org.json.JSONArray
import org.json.JSONObject

/**
 * The search windows (docs/decisions.md: from 15 minutes before every seder until an hour after it, also in the background). The
 * server works them out for seven days, merged and without names, and sends them in the answer to a report (mesh.windows) and in
 * GET /api/mesh/keys (for a phone nobody signed in on). The app keeps them, so a phone without a network still knows when to search.
 * Pure (JVM tests).
 *
 * The server side is being built (branch mesh-carry): parse() takes the likely shapes, so the format can be settled there without a
 * change here: a list of { from, to } (or { start, end }), or of [from, to] pairs, each an ISO time or epoch milliseconds; or an
 * object with such a list in "windows" (or "list").
 */
class SearchWindows(list: List<LongRange>) {
    val list: List<LongRange> = merge(list)

    /** the window `now` is in, or null */
    fun at(now: Long): LongRange? = list.firstOrNull { now in it }
    /** the next window that starts after `now`, or null */
    fun next(now: Long): LongRange? = list.firstOrNull { it.first > now }
    /** when the last window that ended before `now` ended (for the time items may wait for a network after it), or null */
    fun lastEndBefore(now: Long): Long? = list.lastOrNull { it.last < now }?.last
    val isEmpty: Boolean get() = list.isEmpty()

    fun toJson(): JSONArray = JSONArray().apply { list.forEach { put(JSONObject().put("from", it.first).put("to", it.last)) } }

    /** only what is still useful: windows that end after `since` */
    fun after(since: Long) = SearchWindows(list.filter { it.last >= since })

    companion object {
        val NONE = SearchWindows(emptyList())
        /** a window longer than this is not a seder's (a broken answer must not keep the radio on for days) */
        private const val MAX_WINDOW_MS = 16 * 60 * 60_000L
        private const val MAX_WINDOWS = 400

        private fun merge(raw: List<LongRange>): List<LongRange> {
            val sorted = raw.filter { it.last > it.first && it.last - it.first <= MAX_WINDOW_MS }.sortedBy { it.first }
            val out = ArrayList<LongRange>()
            for (r in sorted) {
                val last = out.lastOrNull()
                if (last != null && r.first <= last.last) out[out.size - 1] = last.first..maxOf(last.last, r.last) else out += r
            }
            return out.take(MAX_WINDOWS)
        }

        private fun time(v: Any?): Long? = when (v) {
            is Number -> v.toLong().takeIf { it > 0 }
            is String -> v.toLongOrNull()?.takeIf { it > 0 } ?: isoMs(v)
            else -> null
        }

        /** whatever the server sent (see the class comment); NONE when nothing in it is a window */
        fun parse(any: Any?): SearchWindows {
            val arr: JSONArray = when (any) {
                is JSONArray -> any
                is JSONObject -> any.optJSONArray("windows") ?: any.optJSONArray("list") ?: return NONE
                is String -> try { return parse(if (any.trimStart().startsWith("[")) JSONArray(any) else JSONObject(any)) } catch (_: Exception) { return NONE }
                else -> return NONE
            }
            val out = ArrayList<LongRange>()
            for (k in 0 until minOf(arr.length(), MAX_WINDOWS * 2)) {
                val e = arr.opt(k)
                val from: Long?; val to: Long?
                when (e) {
                    is JSONObject -> { from = time(e.opt("from") ?: e.opt("start")); to = time(e.opt("to") ?: e.opt("end")) }
                    is JSONArray -> { from = time(e.opt(0)); to = time(e.opt(1)) }
                    else -> { from = null; to = null }
                }
                if (from != null && to != null) out += from..to
            }
            return SearchWindows(out)
        }
    }
}

/**
 * What a device says over the air (the plan, 2.2), 8 bytes in the scan response's service data: the version; the flags; a random tag
 * that changes with every window (no name, no device id); the number of items it holds, roughly. Pure (JVM tests).
 */
data class Advert(val flags: Int, val tag: Long, val items: Int) {
    val internet get() = flags and INTERNET != 0
    val hasItems get() = flags and ITEMS != 0
    val hasReceipts get() = flags and RECEIPTS != 0
    val phone get() = flags and PHONE != 0
    val member get() = flags and MEMBER != 0
    val scanning get() = flags and SCANNING != 0

    fun encode(): ByteArray {
        val n = items.coerceIn(0, 0xFFFF)
        return byteArrayOf(VERSION.toByte(), flags.toByte(), (tag shr 24).toByte(), (tag shr 16).toByte(), (tag shr 8).toByte(), tag.toByte(),
            (n shr 8).toByte(), n.toByte())
    }

    companion object {
        const val VERSION = 1
        const val SIZE = 8
        const val INTERNET = 1         // the server answered in the last two minutes (not only "there is a network")
        const val ITEMS = 2            // holds items for the server (its own waiting marks, or other devices')
        const val RECEIPTS = 4         // got receipts lately that others may need
        const val PHONE = 8            // a phone (else a tablet)
        const val MEMBER = 16          // holds a valid certificate (else a guest: nobody signed in)
        const val SCANNING = 32        // scans now (else it only advertises: the other side must connect)

        fun of(internet: Boolean, items: Int, receipts: Boolean, phone: Boolean, member: Boolean, scanning: Boolean, tag: Long) = Advert(
            (if (internet) INTERNET else 0) or (if (items > 0) ITEMS else 0) or (if (receipts) RECEIPTS else 0) or (if (phone) PHONE else 0) or
                (if (member) MEMBER else 0) or (if (scanning) SCANNING else 0), tag and 0xFFFFFFFFL, items)

        /** null when it is not ours (another version, or too short): the peer is then treated as unknown */
        fun decode(b: ByteArray?): Advert? {
            if (b == null || b.size < SIZE || b[0].toInt() != VERSION) return null
            val tag = ((b[2].toLong() and 0xFF) shl 24) or ((b[3].toLong() and 0xFF) shl 16) or ((b[4].toLong() and 0xFF) shl 8) or (b[5].toLong() and 0xFF)
            return Advert(b[1].toInt() and 0xFF, tag, ((b[6].toInt() and 0xFF) shl 8) or (b[7].toInt() and 0xFF))
        }
    }
}

/**
 * Who connects to whom (the plan, 2.4): only when there is something to move. Whoever holds items or fresh receipts connects to a
 * device that has internet, or to a member; whoever has internet connects to a member that holds items. When both would, the one with
 * the smaller tag connects (unless the other does not scan: then this one must). After an exchange the same device is left alone for a
 * while, unless its flags changed. Pure (JVM tests).
 */
object ConnectPolicy {
    const val COOLDOWN_MS = 60_000L
    /** an exchange that moved nothing: a longer rest (the flags stay on for a while, and nothing new would move) */
    const val IDLE_COOLDOWN_MS = 10 * 60_000L

    /** does `a` have a reason to connect to `b` (a's own view) */
    fun wants(a: Advert, b: Advert): Boolean {
        val give = a.member && a.hasItems && (b.internet || b.member)          // a guest gives items to the server only
        val fetch = a.internet && b.member && b.hasItems
        val receipts = a.hasReceipts && (b.hasItems || b.member)
        return give || fetch || receipts
    }

    /**
     * Should this device (me) connect to a peer it sees. peer null: its advert was not readable (no scan response): connect when this
     * device has something to give. last: when this device last finished an exchange with it, with the flags it had then, and whether
     * anything moved.
     */
    fun shouldConnect(me: Advert, peer: Advert?, now: Long, last: Last? = null): Boolean {
        if (last != null && (peer == null || peer.flags == last.flags)) {
            val rest = if (last.moved) COOLDOWN_MS else IDLE_COOLDOWN_MS
            if (now - last.at in 0 until rest) return false
        }
        if (peer == null) return (me.member && me.hasItems) || me.hasReceipts || me.internet
        if (!wants(me, peer)) return false
        if (!wants(peer, me) || !peer.scanning) return true
        if (me.tag == peer.tag) return true                                // a draw (one in four billion): both try, GATT copes
        return me.tag < peer.tag
    }

    data class Last(val at: Long, val flags: Int, val moved: Boolean)
}

/**
 * When the phone searches, and whether its service runs (the plan, "ברקע ובמסך כבוי"). Pure (JVM tests).
 * - In a search window: the service runs (connectedDevice), advertising, and scanning where Android allows it (scanRule).
 * - The app on screen: it searches as long as it is open, with or without a window (no service needed while it is on screen).
 * - Marks of its own waiting: the service runs as before (dataSync when there is no Bluetooth for the mesh).
 * - Items of others it carries: the service stays up to CARRY_AFTER_MS after the window, waiting for a network to deliver them. Out
 *   of the screen the radio is off then, so it is dataSync (the manager's decision, 24.11: connectedDevice only while the radio may
 *   work); with the app on screen connectedDevice and the radio, as in a window.
 * - "עצירה עד הסדר הבא" (the notification's button, Play's rule that a user can stop a connectedDevice service): no search and no
 *   service for the mesh until the next window; own marks waiting still get the service and go out when there is a network.
 */
object MeshMode {
    const val CARRY_AFTER_MS = 2 * 60 * 60_000L

    data class Mode(val service: Boolean, val radio: Boolean, val connectedDevice: Boolean)

    /**
     * serviceRadio: the phone's service runs as connectedDevice (or, before Android 10, with no type at all: StatusService.carriesRadio).
     * Out of the screen the radio works only under it (Play's declaration: the Bluetooth work in the background is the connectedDevice
     * service's); a window whose service is dataSync (connectedDevice refused, or not allowed to change from the background) or that has
     * no service at all searches only while the app is on screen.
     */
    fun of(enabled: Boolean, bleReady: Boolean, btOn: Boolean, inWindow: Boolean, visible: Boolean, ownWaiting: Int, held: Int,
           sinceWindowEnd: Long?, paused: Boolean = false, serviceRadio: Boolean = true): Mode {
        if (!enabled) return Mode(service = ownWaiting > 0, radio = false, connectedDevice = false)
        if (paused) return Mode(service = ownWaiting > 0, radio = false, connectedDevice = false)
        val carrying = held > 0 && sinceWindowEnd != null && sinceWindowEnd in 0..CARRY_AFTER_MS
        // the service runs for the mesh's work (a window, or others' marks to deliver) and for own marks waiting
        val meshWork = bleReady && (inWindow || carrying)
        val service = ownWaiting > 0 || meshWork
        val radio = bleReady && btOn && (visible || (inWindow && serviceRadio))
        // connectedDevice only where the radio may work: a window, or the carrying while the app is on screen (Play: the type says
        // what the service does). Carrying out of the screen only delivers to the server (dataSync), and so do own marks alone, and
        // everything without the Bluetooth permission (Android 14+ refuses connectedDevice without it)
        val connectedDevice = bleReady && (inWindow || (carrying && visible))
        return Mode(service, radio, connectedDevice)
    }

    /**
     * May the phone scan now. Android 12+: the "nearby devices" permission. Android 8 to 11: the location permission (Android asks
     * it for a Bluetooth scan); on Android 10 and 11 also the location switch, and only while the app is on screen: a scan from the
     * background there needs the background location permission, which the app does not ask (decision 5; it advertises then).
     */
    fun canScan(sdk: Int, visible: Boolean, scanPermission: Boolean, fineLocation: Boolean, locationOn: Boolean): Boolean = when {
        sdk >= 31 -> scanPermission
        sdk >= 29 -> fineLocation && locationOn && visible
        else -> fineLocation
    }
}

/**
 * What a delivery to the server came back with (POST /api/mesh/relay for a member, /api/mesh/carry for a phone nobody signed in on),
 * and what the device does (docs/mesh-protocol.md, section 5; the plan, 2.10). Pure (JVM tests).
 */
sealed class RelayOutcome {
    /** 200: the server's receipts (checked by the store before they count) */
    data class Receipts(val receipts: List<Receipt>, val kid: String?) : RelayOutcome()
    /** 403 E_MESH_ORIGIN: nothing went in; drop the listed items, send the rest again */
    data class Origin(val refused: List<Pair<String, String>>) : RelayOutcome()
    /** 403 E_MESH_SIGNATURE: stop until a signed report succeeds (relay), or for a while (carry) */
    object Signature : RelayOutcome()
    /** 403 E_MESH_RELAY: not a member: deliver as a phone nobody signed in on (carry) until a report says member */
    object NotMember : RelayOutcome()
    /** 429: wait */
    data class Rate(val retryAfterMs: Long) : RelayOutcome()
    /** 400, or an answer that is not understood: the request was wrong (the items stay; tried again later) */
    object Bad : RelayOutcome()
    /** 5xx, a network error, no answer: the items stay, tried again later */
    object Failed : RelayOutcome()

    companion object {
        fun of(status: Int, body: String?): RelayOutcome {
            val o = try { if (body.isNullOrEmpty()) null else JSONObject(body) } catch (_: Exception) { null }
            val code = o?.str("code") ?: o?.optJSONObject("extra")?.str("code")
            return when {
                status == 200 && o != null -> Receipts(Receipt.parseAll(o.optJSONArray("receipts")), o.str("kid"))
                status == 429 -> Rate((o?.optLong("retryAfter", 60) ?: 60L).coerceIn(1, 3600) * 1000)
                code == "E_MESH_ORIGIN" -> {
                    val a = o?.optJSONArray("refused") ?: o?.optJSONObject("extra")?.optJSONArray("refused") ?: JSONArray()
                    Origin((0 until a.length()).mapNotNull { k -> a.optJSONObject(k)?.let { r -> r.str("id")?.let { id -> r.str("deviceId")?.let { id to it } } } })
                }
                code == "E_MESH_SIGNATURE" -> Signature
                code == "E_MESH_RELAY" -> NotMember
                status in 400..499 -> Bad
                else -> Failed
            }
        }
    }
}

/** GET /api/time answered by the server itself: 200 with a valid serverTime (a captive Wi-Fi's page answers 200 too). Pure. */
object ServerTime {
    fun answered(code: Int, body: String?): Boolean = code == 200 &&
        (try { isoMs(JSONObject(body ?: "").str("serverTime")) } catch (_: Exception) { null }) != null
}

/**
 * When the phone's service may change its type (connectedDevice ↔ dataSync). A change is a second startForeground, and from Android
 * 12 that is checked again like a start from the background (mayChange). Where it may not (the service's minute tick, an inexact
 * alarm), it is as if Android refused (afterRefusal): dataSync stays dataSync and changes the next time it may; connectedDevice with
 * only own marks left stops and leaves its notification. A first start takes the wanted type. Pure (JVM tests).
 */
object ServiceTypeRule {
    fun <T> pick(current: T?, wanted: T, mayChange: Boolean): T = if (current == null || current == wanted || mayChange) wanted else current

    /**
     * May the type change now: before Android 12 always (no limit on a start from the background there); while the app is on screen;
     * exempt: right inside one of the app's exact alarms (a window's start, its end, the end of the carrying after it) or a tap on the
     * notification's button ("עצירה עד הסדר הבא"), whose exemption lasts a few seconds; or the battery is "unrestricted" for the app
     * (only read: the app never asks for it, decision 4).
     */
    fun mayChange(sdk: Int, visible: Boolean, exempt: Boolean, unrestricted: Boolean): Boolean = sdk < 31 || visible || exempt || unrestricted

    /**
     * What the service does when Android refuses its startForeground, or its type may not change from here (afterRefusal).
     * STOP_KEEP_NOTE: stop, and leave the notification on screen as an ordinary one (StatusService.stopKeepingNote).
     */
    enum class Refused { KEEP, DATA_SYNC, STOP, STOP_KEEP_NOTE }

    /**
     * startForeground(refused) was refused, or that type may not be taken from here. current: the type it runs as (null: this was its
     * first start).
     * - connectedDevice, and dataSync is what it should be now (the window is over and the app is not on screen: own marks, or
     *   others' items it carries, or the user stopped the search): it must not stay connectedDevice with the radio off (Play's
     *   declaration, dataSync's daily limit on Android 15). The manager's decision (24.11): it stops; with own marks waiting its
     *   notification stays and HeartbeatJob sends them. Others' items alone: no notification (waiting counts own marks only), and
     *   HeartbeatJob delivers them too (its report holds a network: Mesh.afterReport, one delivery per run).
     * - Already running otherwise (dataSync that may not become connectedDevice, or the notification posted again): it goes on as it
     *   was, with its marks (never stop here while marks wait).
     * - A first start as connectedDevice (a Bluetooth permission taken away meanwhile): dataSync while own marks wait; otherwise
     *   nothing to do: stop.
     */
    fun <T> afterRefusal(current: T?, refused: T, connectedDevice: T, waiting: Int): Refused = when {
        current == connectedDevice && refused != connectedDevice -> if (waiting > 0) Refused.STOP_KEEP_NOTE else Refused.STOP
        current != null -> Refused.KEEP
        refused == connectedDevice && waiting > 0 -> Refused.DATA_SYNC
        else -> Refused.STOP
    }

    /**
     * Android 15+: dataSync's 6 hours a day are used up (Service.onTimeout): the service must stop at once. The same rule as
     * STOP_KEEP_NOTE (the decision of 23.11, the notification shows while marks wait): with marks waiting its notification stays as
     * an ordinary one and HeartbeatJob sends them; with none it plainly stops.
     */
    fun afterTimeout(waiting: Int): Refused = if (waiting > 0) Refused.STOP_KEEP_NOTE else Refused.STOP
}

/**
 * What the mesh wants of the phone's service right now, decided at once from any thread (the exact alarms' receiver, the service's
 * own checks, the screen leaving), also before the mesh thread looked again (Mesh.serviceNow, Mesh.connectedDeviceNow). mode: what the
 * mesh thread decided when it last looked (MeshMode.of); windowByClock: a search window by the clock right now, not paused by the
 * user, BLE ready (Mesh.windowNow). Pure (JVM tests).
 *
 * A window by the clock always counts. The bug of 25.11 (S24, 1.7.0/36): the process was alive (the report job holds it), the mesh
 * had last looked before the window began (mode.service false), and the window counted only before the mesh's first look ever; the
 * exact alarm at the window's start found nothing to start, and the start the mesh asked for once it looked again had no exemption
 * (the app not on screen), so the service never came up. MeshMode.of gives a service in every such window anyway (bleReady and
 * inWindow), so the clock adds nothing the mesh would not want: it only says it before the mesh looked again.
 */
object ServiceWant {
    fun service(mode: MeshMode.Mode, windowByClock: Boolean): Boolean = mode.service || windowByClock

    /**
     * connectedDevice: a window by the clock (inside the exact alarm at a window's start the type must be right at once, its exemption
     * lasts seconds), or the carrying after a window while the app is on screen (MeshMode); out of the screen that carrying is dataSync
     * at once, also before the mesh looked again (MainActivity.onStop asks for the change while Android still allows it).
     */
    fun connectedDevice(mode: MeshMode.Mode, bleReady: Boolean, windowByClock: Boolean, visible: Boolean): Boolean =
        bleReady && (windowByClock || (mode.connectedDevice && visible))
}

/**
 * The phone's two alarms (MeshSchedule), both exact when "alarms & reminders" allows it (the service may start or change its type
 * from them): one at the next window's start, and one that wakes the phone when the radio must stop and the service must leave
 * connectedDevice: at the end of the window it is in, at the end of the time it may carry others' marks after a window, or else at
 * the end of the next window. A Handler does not run while the CPU sleeps, so the stop must not wait for one. Pure (JVM tests).
 */
object AlarmPlan {
    data class Plan(val start: Long?, val wake: Long?)

    fun of(w: SearchWindows, now: Long): Plan {
        val start = w.next(now)?.first
        val current = w.at(now)
        val carryEnd = w.lastEndBefore(now)?.plus(MeshMode.CARRY_AFTER_MS)?.takeIf { it > now }
        val wake = when {
            current != null -> current.last + 1_000
            carryEnd != null -> carryEnd + 1_000
            else -> w.next(now)?.last?.plus(1_000)
        }
        return Plan(start, wake)
    }
}

/**
 * When the phone asks GET /api/mesh/keys again (the keys and the search windows): when the app opens (not more than every 5
 * minutes), every hour, and when the windows it holds run out within 12 hours; never before a 429's retryAfter, and not more than
 * once a minute. All the yeshiva's phones leave from one IP, and the server counts them together (600 in 10 minutes). Pure.
 */
object KeysRule {
    const val OPEN_MS = 5 * 60_000L
    const val SOON_MS = 12 * 60 * 60_000L
    const val TRY_GAP_MS = 60_000L

    fun due(now: Long, hasKeys: Boolean, keysAt: Long, triedAt: Long, retryAt: Long, windowsUntil: Long, opening: Boolean = false): Boolean {
        if (now < retryAt || now - triedAt in 0 until TRY_GAP_MS) return false
        if (!hasKeys) return true
        if (opening && now - keysAt > OPEN_MS) return true
        if (now - keysAt > RelayApi.KEYS_EVERY_MS) return true
        return windowsUntil > 0 && windowsUntil - now < SOON_MS && now - keysAt > 10 * 60_000L
    }
}

/**
 * One delivery to the server at a time; one that never finished (an answer lost on the way between threads) does not block the next
 * for ever: after STUCK_MS a new one may start. Pure (JVM tests).
 */
class RelayGate {
    private var since = 0L
    val busy: Boolean get() = since != 0L

    /** a delivery is under way, and not long enough to be given up */
    fun blocked(now: Long): Boolean = since != 0L && now - since in 0 until STUCK_MS

    fun tryStart(now: Long): Boolean {
        if (blocked(now)) return false
        since = now.coerceAtLeast(1)
        return true
    }

    fun finish() { since = 0L }

    companion object { const val STUCK_MS = 2 * 60_000L }
}

/** the waits after a failed delivery: 30 seconds, doubling, at most 10 minutes. Pure. */
object RelayBackoff {
    fun after(failures: Int): Long = (30_000L shl (failures - 1).coerceIn(0, 5)).coerceAtMost(10 * 60_000L)
}

/** the request bodies and their signed texts (docs/mesh-protocol.md, sections 5 and 5a). Pure. */
object RelayApi {
    const val RELAY_PATH = "/api/mesh/relay"
    const val CARRY_PATH = "/api/mesh/carry"
    const val KEYS_PATH = "/api/mesh/keys"
    const val RELAY_MAX_ITEMS = 500
    const val RELAY_MAX_PAYLOAD = 1_800_000          // the server takes about 1.9 MB
    const val CARRY_MAX_ITEMS = 100
    const val CARRY_MAX_PAYLOAD = 390_000            // the server takes 400,000 characters; the envelope's own text is outside it
    /** the server counts 20 carries in 10 minutes for one phone's key: one every 30 seconds at most */
    const val CARRY_MIN_GAP_MS = 30_000L
    /** E_MESH_SIGNATURE on a carry: the clock is off by a day, or the key is broken: again after an hour (or a new start) */
    const val CARRY_SIGNATURE_PAUSE_MS = 60 * 60_000L
    /** the keys and windows again at least this often while there is internet (and every time the app opens) */
    const val KEYS_EVERY_MS = 60 * 60_000L

    fun payload(items: List<Item>): String = JSONObject().put("items", JSONArray().apply { items.forEach { put(it.raw) } }).toString()
    fun relayText(deviceId: String, ts: Long, payload: String) = "rishum-mesh-relay|$deviceId|$ts|$payload"
    fun carryText(x: String, y: String, ts: Long, payload: String) = "rishum-mesh-carry|$x|$y|$ts|$payload"
    fun relayBody(deviceId: String, ts: Long, payload: String, signature: String): String =
        JSONObject().put("deviceId", deviceId).put("ts", ts).put("payload", payload).put("signature", signature).toString()
    fun carryBody(x: String, y: String, ts: Long, payload: String, signature: String): String =
        JSONObject().put("key", JSONObject().put("x", x).put("y", y)).put("ts", ts).put("payload", payload).put("signature", signature).toString()
}
