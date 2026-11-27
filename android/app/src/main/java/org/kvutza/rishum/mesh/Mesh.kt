package org.kvutza.rishum.mesh

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import org.kvutza.rishum.BuildConfig
import org.kvutza.rishum.Config
import org.kvutza.rishum.Edition
import org.kvutza.rishum.Main
import org.kvutza.rishum.MainActivity
import org.kvutza.rishum.Net
import org.kvutza.rishum.Notifier
import org.kvutza.rishum.Status
import org.kvutza.rishum.StatusService
import org.kvutza.rishum.WebHost
import org.kvutza.rishum.kiosk.NativeKey
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.SecureRandom
import java.text.SimpleDateFormat
import java.time.LocalDate
import java.util.Date
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * The Bluetooth mesh on this device (docs/mesh-protocol.md; docs/plans/phone-and-mesh.md; the plan of 24.11 for the phones). Shared
 * code, on only where Edition.meshEnabled (the phone edition now; the tablets later, with the same code).
 *
 * One thread ("mesh") owns everything here: the store (MeshStore), the server's keys, the certificate, the search windows and the
 * links. BLE callbacks, the page's bridge and the report come to it. It decides, every few seconds while the radio is on:
 * - whether to search (MeshMode): in a search window, or while the app is on screen; whether the service runs (StatusService).
 * - what to advertise (Advert), whether to scan (Android's rules), whom to connect to (ConnectPolicy), the exchange (Session).
 * - when to deliver what it carries to the server: POST /api/mesh/relay as a member, /api/mesh/carry as a phone nobody signed in on;
 *   the receipts that come back are checked before anything is deleted, and go back over the mesh to whoever holds a copy.
 * - when to fetch the keys and the windows again (GET /api/mesh/keys: when the app opens, and every hour while there is internet).
 * The local key (kiosk/NativeKey.kt) signs the challenge and the envelopes; it never leaves the Keystore.
 * Logcat tag "RishumMesh": a line for every exchange and every delivery, ids and counts only.
 */
@SuppressLint("StaticFieldLeak")
object Mesh {
    private const val TAG = "RishumMesh"
    private const val STORE_FILE = "mesh-store.json"
    /** "I have internet": the server answered within this time (not only "there is a network") */
    private const val INTERNET_MS = 2 * 60_000L
    private const val PEERS_MS = 60 * 60_000L
    private const val SCAN_RESTART_MS = 25 * 60_000L        // a scan longer than 30 minutes drops to a low priority
    private const val LOW_LATENCY_MS = 10_000L               // the app opens: a quick look around

    private val thread: HandlerThread by lazy { HandlerThread("mesh").apply { start() } }
    private val handler: Handler by lazy { Handler(thread.looper) }
    private val io = Executors.newSingleThreadExecutor()
    private val random = SecureRandom()

    @Volatile private var app: Context? = null
    @Volatile var state = MeshState()
        private set
    @Volatile private var stateJson = "null"
    @Volatile private var peersNow: List<String> = emptyList()
    @Volatile private var relayedNow = 0
    @Volatile private var serverOkAt = 0L
    @Volatile var mode = MeshMode.Mode(service = false, radio = false, connectedDevice = false)
        private set

    // ===== the mesh thread's own =====
    private var store = MeshStore()
    private var keys: ServerKeys? = null
    private var cert: Cert? = null
    private var windows = SearchWindows.NONE
    private var windowsUntil = 0L
    private var keysAt = 0L
    private var keysTriedAt = 0L
    private var keysRetryAt = 0L            // a 429's retryAfter
    private var pingedAt = 0L               // GET /api/time: "I have internet" while devices are near
    private var fetchingKeys = false
    private var relayBlocked = false
    private var notMember = false
    private var carryPausedUntil = 0L
    private var nextRelayAt = 0L
    private var relayFailures = 0
    private var lastCarryAt = 0L
    private val relaying = RelayGate()
    private var pausedUntil = 0L
    private var relayedToday = 0
    private var relayedDay = ""
    private var lastSentCount = 0
    private var lastSentAt = 0L
    private val peers = LinkedHashMap<String, Long>()
    private val nearby = HashMap<String, Long>()
    private val adverts = HashMap<String, Advert?>()
    private val lastMeet = HashMap<String, ConnectPolicy.Last>()
    private val links = LinkTable()
    private var transport: BleMesh? = null
    private var tag = 0L
    private var tagFor: Long? = -1L
    private var advertisedAt = 0L
    private var scanStartedAt = 0L
    private var scanLow = false
    private var lowUntil = 0L
    private var radioWasOn = false
    private var saveDue = false
    private var ownKeyX: String? = null
    private var ownKeyY: String? = null

    val enabled: Boolean get() = Edition.meshEnabled
    private val kind: String get() = if (BuildConfig.PHONE) "phone" else "tablet"
    private fun prefs(c: Context): SharedPreferences = c.getSharedPreferences("mesh", Context.MODE_PRIVATE)

    /** the app started (Edition.onAppCreate), or a receiver woke the process: idempotent */
    fun init(ctx: Context) {
        if (!enabled || app != null) return
        val a = ctx.applicationContext
        synchronized(this) { if (app != null) return; app = a }
        handler.post { load(a); evaluate(); Main.post { Edition.meshWindowsChanged(a) } }
        try {
            a.registerReceiver(object : BroadcastReceiver() {
                override fun onReceive(c: Context, i: Intent) { handler.post { if (!transportEnabled()) dropRadio(); evaluate() } }
            }, IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED))
        } catch (_: Exception) { }
    }

    private fun transportEnabled() = transport?.enabled == true

    // ===== inputs =====

    /** the page handed over this device's waiting marks (RishumNative.meshOffer) */
    fun onOffer(json: String) {
        if (!enabled) return
        handler.post {
            val o = try { JSONObject(json) } catch (_: Exception) { return@post }
            if (store.setOffer(o)) dirty()
            if (store.forPage > 0) pushToPage()
            evaluate()
        }
    }

    /** the page applied receipts (RishumNative.meshApplied): { deleted, rejected, invalid, unknown } */
    fun onApplied(json: String) {
        if (!enabled) return
        handler.post {
            val o = try { JSONObject(json) } catch (_: Exception) { return@post }
            fun ids(k: String) = o.optJSONArray(k)?.let { a -> (0 until a.length()).map { a.optString(it) }.filter { it.isNotEmpty() } } ?: emptyList()
            store.pageApplied(ids("deleted"), ids("rejected"))
            dirty(); evaluate()
        }
    }

    /** the site finished loading in the WebView: receipts waiting for the page go to it (once its bridge is up) */
    fun onPageLoaded() {
        if (!enabled) return
        handler.postDelayed({ if (store.forPage > 0) pushToPage() }, 3_000)
    }

    /** the app came to the screen: the keys and windows again (they follow the schedule), a quick scan, and a look at everything */
    fun onAppOpened() {
        if (!enabled) return
        handler.post {
            val now = System.currentTimeMillis()
            lowUntil = now + LOW_LATENCY_MS
            if (KeysRule.due(now, keys != null, keysAt, keysTriedAt, keysRetryAt, windowsUntil, opening = true)) fetchKeysAsync(now)
            evaluate()
        }
    }

    fun onVisibility() { if (enabled) handler.post { evaluate() } }

    /** any answer of the server (the report's 200): the advert's "I have internet" */
    fun serverAnswered() { serverOkAt = System.currentTimeMillis() }

    /**
     * The answer to a report (kiosk/Heartbeat.kt): "mesh" carries the server's keys and, for a member, a fresh certificate. A signed
     * report that succeeded lifts a stop after E_MESH_SIGNATURE (the protocol: no delivery at all until then, not by carry either).
     */
    fun onReport(mesh: JSONObject?, signed: Boolean) {
        if (!enabled) return
        handler.post {
            if (signed) relayBlocked = false
            if (mesh != null) {
                ServerKeys.parse(mesh)?.let { keys = it }
                val member = mesh.optBoolean("member")
                notMember = !member
                cert = if (member) Cert.parse(mesh.optJSONObject("cert")) ?: cert else null
            }
            saveState(); evaluate()
        }
    }

    /**
     * The phone's report job holds a network now (Heartbeat.report → here, on the report's own thread, before the job may end): the
     * keys and windows when due, and one delivery of what this device carries. Blocks for at most a few requests.
     */
    fun afterReport(ctx: Context) {
        if (!enabled) return
        init(ctx)
        val now = System.currentTimeMillis()
        val due = onMesh { !fetchingKeys && KeysRule.due(now, keys != null, keysAt, keysTriedAt, keysRetryAt, windowsUntil) } ?: false
        if (due) { val (code, body) = http("GET", RelayApi.KEYS_PATH, null); onMesh { keysAnswered(code, body, System.currentTimeMillis()) } }
        val req = onMesh { prepareRelay(System.currentTimeMillis()) } ?: return
        val (code, body) = http("POST", req.path, req.body)
        onMesh { finishRelay(req, code, body) }
    }

    /**
     * The notification's button: no search until the current window ends (or until the next one). done: once the pause is saved and
     * the mesh looked again (the receiver then lets the service leave connectedDevice, inside the tap's exemption).
     */
    fun pause(done: (() -> Unit)? = null) {
        if (!enabled) { done?.invoke(); return }
        handler.post {
            try {
                val now = System.currentTimeMillis()
                pausedUntil = windows.at(now)?.last?.plus(1) ?: windows.next(now)?.first ?: (now + 2 * 60 * 60_000L)
                Log.i(TAG, "paused until ${Date(pausedUntil)}")
                saveState(); evaluate()
            } finally { done?.invoke() }
        }
    }

    fun resume() { if (enabled) handler.post { pausedUntil = 0; saveState(); evaluate() } }

    /** from StatusService's tick, an alarm, the boot: look again. done: once it looked (an alarm's receiver waits for it) */
    fun tick(done: (() -> Unit)? = null) {
        if (!enabled) { done?.invoke(); return }
        handler.post { try { evaluate() } finally { done?.invoke() } }
    }

    /** a revoked device deletes its local data (Revoked.kt): what it carries and its own offer, the certificate, the peers */
    fun wipe(ctx: Context) {
        if (!enabled) return
        init(ctx)
        handler.post {
            store.clear(); cert = null; peers.clear(); relayedToday = 0; lastSentCount = 0; notMember = false; relayBlocked = false
            for (l in links.links) l.close()
            links.dropAll()
            app?.let { try { File(it.filesDir, STORE_FILE).delete() } catch (_: Exception) { } }
            saveState(); evaluate()
        }
    }

    // ===== what others read =====

    /** the page's indicator (RishumNative.meshState) */
    fun stateJson(): String = if (enabled) stateJson else "null"

    /** the report's fields (docs/mesh-protocol.md, section 3): Bluetooth on, members seen lately, delivered today, held now */
    fun reportInfo(info: JSONObject) {
        if (!enabled) return
        val s = state
        info.put("bluetooth", s.bluetooth == "on").put("meshPeers", JSONArray(peersNow.take(20))).put("meshRelayedToday", relayedNow).put("meshHeld", s.holding)
    }

    /** the notification's mesh part, or null (StatusService/Notifier) */
    fun note(): MeshText.Note? {
        if (!enabled) return null
        val fmt = SimpleDateFormat("HH:mm", Locale.getDefault())
        return MeshText.note(state, System.currentTimeMillis()) { fmt.format(Date(it)) }
    }

    /** the details window's lines (MeshPanel, the phone) */
    fun panelLines(): List<String> {
        val fmt = SimpleDateFormat("HH:mm", Locale.getDefault())
        val today = LocalDate.now()
        // the day's name, never a Gregorian date on a screen (CLAUDE.md, section 3); the windows reach a week ahead at most
        val day = { ms: Long -> MeshText.dayWord(java.time.Instant.ofEpochMilli(ms).atZone(java.time.ZoneId.systemDefault()).toLocalDate(), today) }
        return MeshText.panel(state, System.currentTimeMillis(), { fmt.format(Date(it)) }, day)
    }

    // ===== at once, from any thread (the service and the receivers decide before the mesh thread has looked) =====

    @Volatile private var evaluated = false

    /** the windows as last kept on disk (the mesh thread keeps them there whenever they change) */
    fun windowsSaved(ctx: Context): SearchWindows = SearchWindows.parse(prefs(ctx.applicationContext).getString("windows", null))

    /** BLE is there and the permissions the mesh's service needs are given (Android 14+ refuses a connectedDevice service without) */
    fun bleReady(ctx: Context): Boolean {
        val a = ctx.applicationContext
        if (!a.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)) return false
        val p = perms(a)
        return p.advertise && p.connect
    }

    /** now in a search window, not stopped by the user, and BLE ready: the alarm and the boot start the service for this */
    fun windowNow(ctx: Context): Boolean {
        if (!enabled) return false
        val now = System.currentTimeMillis()
        if (prefs(ctx.applicationContext).getLong("pausedUntil", 0) > now) return false
        return windowsSaved(ctx).at(now) != null && bleReady(ctx)
    }

    /**
     * The phone's service is wanted by the mesh (StatusService.shouldRun). A window by the clock counts at once, also when the mesh
     * last looked before it began (ServiceWant: the exact alarm at a window's start decides before the mesh looks again, inside its
     * exemption; the bug of 25.11 counted the clock only before the mesh's first look).
     */
    fun serviceNow(ctx: Context): Boolean {
        if (!enabled) return false
        init(ctx)
        return ServiceWant.service(mode, windowNow(ctx))
    }

    /**
     * The phone's service may run as connectedDevice now (StatusService picks its type). A window by the clock counts at once, also
     * before the mesh thread looked again: inside the exact alarm at a window's start the type must change right away (its exemption
     * lasts seconds). The carrying after a window only while the app is on screen (ServiceWant.connectedDevice).
     */
    fun connectedDeviceNow(ctx: Context): Boolean {
        if (!enabled) return false
        return ServiceWant.connectedDevice(mode, bleReady(ctx), windowNow(ctx), MainActivity.visible)
    }

    // ===== permissions and the radio =====

    private data class Perms(val scan: Boolean, val advertise: Boolean, val connect: Boolean, val fine: Boolean, val locationOn: Boolean)

    private fun perms(a: Context): Perms {
        fun has(p: String) = ContextCompat.checkSelfPermission(a, p) == PackageManager.PERMISSION_GRANTED
        val fine = Build.VERSION.SDK_INT <= 30 && has(Manifest.permission.ACCESS_FINE_LOCATION)
        val locOn = try { a.getSystemService(LocationManager::class.java)?.isLocationEnabled == true } catch (_: Exception) { false }
        return if (Build.VERSION.SDK_INT >= 31) Perms(has(Manifest.permission.BLUETOOTH_SCAN), has(Manifest.permission.BLUETOOTH_ADVERTISE),
            has(Manifest.permission.BLUETOOTH_CONNECT), fine, locOn)
        else Perms(scan = false, advertise = true, connect = true, fine = fine, locationOn = locOn)     // BLUETOOTH and BLUETOOTH_ADMIN: granted at install
    }

    private val listener = object : MeshTransport.Listener {
        override fun onPeerSeen(address: String, advert: Advert?) {
            val now = System.currentTimeMillis()
            nearby[address] = now
            adverts[address] = advert
            val t = transport ?: return
            if (!mode.radio || t.busyOutbound || links.has(address)) return
            val me = myAdvert(now, t)
            if (ConnectPolicy.shouldConnect(me, advert, now, lastMeet[address])) {
                // until the exchange says how it went: as if something moved (the short rest), so a failed connect is not retried at once
                lastMeet[address] = ConnectPolicy.Last(now, advert?.flags ?: -1, moved = true)
                if (t.connect(address)) Log.i(TAG, "connecting (${describe(advert)})")
            }
        }

        override fun onLinkOpen(link: MeshLink, initiator: Boolean) {
            val ls = LinkSession(host, link, System::currentTimeMillis) { ended(it) }
            links.open(link, ls)
            ls.start()
            publish()
            handler.removeCallbacks(linkClock)
            handler.postDelayed(linkClock, 5_000)
        }

        override fun onLinkFrame(link: MeshLink, frame: ByteArray) { links[link]?.onFrame(frame) }

        override fun onLinkClosed(link: MeshLink) {
            links.closed(link)
            publish()
            if (!mode.radio && radioWasOn && links.isEmpty) dropRadio()
        }
    }

    private val linkClock = object : Runnable {
        override fun run() {
            links.checkTime()
            if (!links.isEmpty) handler.postDelayed(this, 5_000)
        }
    }

    private fun describe(a: Advert?) = if (a == null) "unknown" else "${if (a.member) "member" else "guest"}${if (a.internet) ", internet" else ""}${if (a.hasItems) ", items ${a.items}" else ""}"

    private fun ended(ls: LinkSession) {
        val s = ls.session
        val now = System.currentTimeMillis()
        Log.i(TAG, "exchange: ${s.end}, peer ${if (s.peerMember == true) "member" else "guest"}, gave ${s.itemsGiven}, took ${s.itemsTaken}, receipts ${s.receiptsGiven}/${s.receiptsTaken}")
        s.peerDeviceId?.let { peers.remove(it); peers[it] = now }
        links.closed(ls.link)              // out of the table now: a link whose transport never reports it closed must not stay
        lastMeet[ls.address] = ConnectPolicy.Last(now, adverts[ls.address]?.flags ?: -1, s.moved)
        if (s.moved) dirty()
        if (s.itemsTaken > 0) nextRelayAt = minOf(nextRelayAt, now)
        handler.post { evaluate() }
    }

    private fun myAdvert(now: Long, t: BleMesh): Advert {
        val id = identityNow(now)
        return Advert.of(internet = now - serverOkAt < INTERNET_MS, items = store.ownOffered + store.heldCount, receipts = store.freshReceipts(now) > 0,
            phone = kind == "phone", member = id.member, scanning = t.scanning, tag = tag)
    }

    private fun identityNow(now: Long): Identity {
        if (ownKeyX == null) NativeKey.jwk()?.let { ownKeyX = it.optString("x"); ownKeyY = it.optString("y") }
        return Identity.of(if (notMember) null else cert, keys, ownKeyX, kind, now)
    }

    /**
     * Everything off. Every exchange ends with it: the transport reports its links closed, and whatever it did not (Bluetooth turned
     * off under a link, a link whose peer went silent) leaves the table too (LinkTable.dropAll). A link left there kept the radio on
     * after the window, the indicator and the notification on "connected", and blocked a new connection.
     */
    private fun dropRadio() {
        radioWasOn = false                 // first: a link the transport reports closed meanwhile does not call this again
        transport?.stop()
        if (links.dropAll() > 0) Log.i(TAG, "radio off: open exchanges ended")
        advertisedAt = 0
        scanStartedAt = 0
        publish()
    }

    // ===== the decision, every few seconds while the radio is on =====

    private val tickRunnable = Runnable { evaluate() }

    private fun evaluate() {
        val a = app ?: return
        val now = System.currentTimeMillis()
        if (pausedUntil in 1..now) { pausedUntil = 0; saveState() }
        val t = transport ?: BleMesh(a, handler, listener).also { transport = it }
        val p = perms(a)
        val bleReady = t.supported && p.advertise && p.connect
        val win = windows.at(now)
        // out of the screen the radio works only under the connectedDevice service (StatusService tells the mesh when that changes)
        val m = MeshMode.of(true, bleReady, t.enabled, win != null, MainActivity.visible, Status.current.waiting, store.heldCount,
            windows.lastEndBefore(now)?.let { now - it }, paused = pausedUntil > now, serviceRadio = StatusService.carriesRadio)
        val serviceChanged = m.service != mode.service || m.connectedDevice != mode.connectedDevice || !evaluated
        mode = m
        evaluated = true
        // the window ended (the end alarm woke the phone for this), or the app left the screen: off now, open exchanges with it
        if (m.radio) radio(t, p, now, win) else if (radioWasOn || !links.isEmpty) dropRadio()
        // nearby: devices seen in the last two minutes
        nearby.values.removeAll { now - it > 2 * 60_000L }
        while (peers.isNotEmpty() && now - peers.values.first() > PEERS_MS) peers.remove(peers.keys.first())
        store.prune(now)
        maybeRelay(now)
        maybeFetchKeys(now)
        if (saveDue) saveStore(a)
        publish(t, p)
        if (serviceChanged || m.service != StatusService.running) Main.post { if (m.service) StatusService.startIfNeeded(a) else StatusService.refresh(a) }
        handler.removeCallbacks(tickRunnable)
        handler.postDelayed(tickRunnable, if (m.radio) 10_000 else if (m.service) 30_000 else 120_000)
    }

    private fun radio(t: BleMesh, p: Perms, now: Long, win: LongRange?) {
        radioWasOn = true
        // a new random tag for every window (and for every time on screen outside one): nothing to follow a phone by
        val tagKey = win?.first
        if (tagKey != tagFor || tag == 0L) { tag = (random.nextInt().toLong() and 0xFFFFFFFFL).coerceAtLeast(1); tagFor = tagKey }
        val canScan = MeshMode.canScan(Build.VERSION.SDK_INT, MainActivity.visible, p.scan, p.fine, p.locationOn)
        if (canScan) {
            val low = now < lowUntil
            if (!t.scanning || low != scanLow || now - scanStartedAt > SCAN_RESTART_MS) { t.scan(low); scanStartedAt = now; scanLow = low }
        } else if (t.scanning) t.stopScan()
        if (t.canAdvertise) {
            val ad = myAdvert(now, t)
            val shown = t.advertised
            // again when what it says changed (at most every 5 seconds), and every 5 minutes anyway: a connection may have ended it
            if ((shown == null || shown.flags != ad.flags || shown.items != ad.items || now - advertisedAt > 5 * 60_000L) && now - advertisedAt >= 5_000) {
                t.advertise(ad); advertisedAt = now
            }
        }
    }

    private fun publish(t: BleMesh? = transport, p: Perms? = app?.let(::perms)) {
        val now = System.currentTimeMillis()
        val supported = t?.supported == true
        val permsOk = p != null && (if (Build.VERSION.SDK_INT >= 31) p.scan && p.advertise && p.connect else p.fine)
        val bt = when { !supported -> "unsupported"; !permsOk -> "no-permission"; t?.enabled != true -> "off"; else -> "on" }
        val win = windows.at(now)
        val alarms = Edition.exactAlarmsAllowed(app)
        val s = MeshState(enabled = true, bluetooth = bt, radio = mode.radio, scanning = t?.scanning == true, windowEnd = win?.last,
            nextWindow = windows.next(now)?.first, paused = pausedUntil > now, nearby = nearby.size, connected = links.size,
            holding = store.heldCount, origins = store.heldOrigins, ownOffered = store.ownOffered, internet = now - serverOkAt < INTERNET_MS,
            lastSentCount = lastSentCount, lastSentAt = lastSentAt, member = identityNow(now).member, alarms = alarms, service = mode.service)
        peersNow = peers.keys.reversed()
        relayedNow = if (relayedDay == LocalDate.now().toString()) relayedToday else 0
        if (s == state) return
        state = s
        val json = s.toJson().toString()
        stateJson = json
        val a = app ?: return
        Main.post {
            if (StatusService.running) Notifier.update(a, Status.current)
            if (WebHost.ownPage.get()) WebHost.js("window.rishumApp&&window.rishumApp.meshState&&window.rishumApp.meshState(${JSONObject.quote(json)})")
        }
    }

    // ===== the exchange's host =====

    private val host = object : SessionHost {
        override fun now() = System.currentTimeMillis()
        override fun identity() = identityNow(now())
        override fun keys() = keys
        override fun sign(text: String) = NativeKey.sign(text)
        override fun nonce() = ByteArray(16).also(random::nextBytes)
        override fun inventory() = store.inventory()
        override fun receiptsFor(entries: List<InvEntry>) = store.receiptsFor(entries)
        override fun wants(entries: List<InvEntry>) = store.wants(entries)
        override fun itemsFor(hashes: List<String>) = store.itemsFor(hashes)
        override fun takeItems(items: List<Item>, from: String) = store.accept(items, now()).also { if (it > 0) dirty() }
        override fun takeReceipts(receipts: List<Receipt>) = applyReceipts(receipts).verified
    }

    private fun applyReceipts(list: List<Receipt>): MeshStore.ReceiptsOutcome {
        val now = System.currentTimeMillis()
        val out = store.addReceipts(list, keys, now)
        if (out.verified > 0 || out.heldDeleted > 0) dirty()
        if (out.own > 0) pushToPage()
        // receipts under a kid this device does not know: the server's keys changed; fetch them (the receipts come again)
        if (out.unknownKid > 0 && now >= keysRetryAt && now - keysTriedAt > KeysRule.TRY_GAP_MS) fetchKeysAsync(now)
        return out
    }

    /** receipts for this device's own marks go to the page, which checks them itself and takes the marks off its queue */
    private fun pushToPage() {
        Main.post {
            if (!WebHost.alive || !WebHost.ownPage.get()) return@post
            handler.post {
                val list = store.takeForPage()
                if (list.isEmpty()) return@post
                val json = JSONArray().apply { list.forEach { put(it.raw) } }.toString()
                Main.post { WebHost.js("window.rishumApp&&window.rishumApp.meshReceipts&&window.rishumApp.meshReceipts(${JSONObject.quote(json)})") }
            }
        }
    }

    // ===== delivering to the server =====

    private class Req(val path: String, val body: String, val member: Boolean, val count: Int)

    private fun prepareRelay(now: Long): Req? {
        if (store.heldCount == 0 || now < nextRelayAt || keys == null) return null
        val id = identityNow(now)
        // a member relays; a phone nobody signed in on (or a member the server says is not one now: E_MESH_RELAY) carries.
        // After E_MESH_SIGNATURE on the relay nothing is delivered at all, not by carry either, until a signed report succeeds (the protocol)
        if (id.member && relayBlocked) return null
        val member = id.member
        if (!member && (now < carryPausedUntil || now - lastCarryAt < RelayApi.CARRY_MIN_GAP_MS)) return null
        if (relaying.blocked(now)) return null       // one at a time; one that never finished is given up after RelayGate.STUCK_MS
        val x = ownKeyX ?: return null
        val y = ownKeyY ?: return null
        val items = store.forServer(if (member) RelayApi.RELAY_MAX_ITEMS else RelayApi.CARRY_MAX_ITEMS,
            if (member) RelayApi.RELAY_MAX_PAYLOAD else RelayApi.CARRY_MAX_PAYLOAD)
        if (items.isEmpty()) return null
        val payload = RelayApi.payload(items)
        val text = if (member) RelayApi.relayText(id.deviceId!!, now, payload) else RelayApi.carryText(x, y, now, payload)
        val sig = NativeKey.sign(text) ?: return null
        relaying.tryStart(now)
        if (!member) lastCarryAt = now
        return Req(if (member) RelayApi.RELAY_PATH else RelayApi.CARRY_PATH,
            if (member) RelayApi.relayBody(id.deviceId!!, now, payload, sig) else RelayApi.carryBody(x, y, now, payload, sig), member, items.size)
    }

    private fun maybeRelay(now: Long) {
        if (!Net.usable) return
        val req = prepareRelay(now) ?: return
        io.execute {
            val (code, body) = http("POST", req.path, req.body)
            handler.post { finishRelay(req, code, body) }
        }
    }

    private fun finishRelay(req: Req, code: Int, body: String?) {
        relaying.finish()
        val now = System.currentTimeMillis()
        val what = if (req.member) "relay" else "carry"
        when (val o = RelayOutcome.of(code, body)) {
            is RelayOutcome.Receipts -> {
                serverOkAt = now
                relayFailures = 0
                val out = applyReceipts(o.receipts)
                val accepted = o.receipts.count { it.result == "accepted" }
                val stored = o.receipts.count { it.stored }
                val today = LocalDate.now().toString()
                if (relayedDay != today) { relayedDay = today; relayedToday = 0 }
                relayedToday += accepted
                if (stored > 0) { lastSentCount = stored; lastSentAt = now }
                Log.i(TAG, "$what: ${req.count} sent, ${o.receipts.size} receipts ($accepted accepted, ${out.verified} checked out)")
                nextRelayAt = now + if (req.member) 2_000 else RelayApi.CARRY_MIN_GAP_MS
            }
            is RelayOutcome.Origin -> { Log.i(TAG, "$what: E_MESH_ORIGIN, ${store.drop(o.refused)} dropped"); nextRelayAt = now }
            RelayOutcome.Signature -> {
                Log.i(TAG, "$what: E_MESH_SIGNATURE")
                serverOkAt = now
                if (req.member) relayBlocked = true else carryPausedUntil = now + RelayApi.CARRY_SIGNATURE_PAUSE_MS
            }
            RelayOutcome.NotMember -> { Log.i(TAG, "$what: E_MESH_RELAY (not a member now)"); serverOkAt = now; notMember = true }
            is RelayOutcome.Rate -> { Log.i(TAG, "$what: E_MESH_RATE"); serverOkAt = now; nextRelayAt = now + o.retryAfterMs }
            RelayOutcome.Bad, RelayOutcome.Failed -> {
                relayFailures++
                nextRelayAt = now + RelayBackoff.after(relayFailures)
                Log.i(TAG, "$what: HTTP $code, again in ${(nextRelayAt - now) / 1000}s")
            }
        }
        dirty(); saveState()
        handler.post { evaluate() }
    }

    // ===== the keys and the windows =====

    /**
     * The keys and windows: every hour, with none at all, or when the windows held run out soon (KeysRule; also when the app opens).
     * Not to keep "I have internet" fresh: all the yeshiva's phones share one IP and its limit. For that, while the radio is on and
     * devices are near, GET /api/time (the server's clock: no database, no limit of its own) at most every 90 seconds.
     */
    private fun maybeFetchKeys(now: Long) {
        if (!Net.usable || fetchingKeys) return
        if (KeysRule.due(now, keys != null, keysAt, keysTriedAt, keysRetryAt, windowsUntil)) { fetchKeysAsync(now); return }
        if (mode.radio && nearby.isNotEmpty() && now - serverOkAt > PING_MS && now - pingedAt > PING_MS) {
            pingedAt = now
            // only the server's own answer counts: a login page of a captive Wi-Fi, or a proxy, answers 200 too
            io.execute {
                val (code, body) = http("GET", TIME_PATH, null)
                if (ServerTime.answered(code, body)) serverOkAt = System.currentTimeMillis()
            }
        }
    }
    private const val PING_MS = 90_000L
    private const val TIME_PATH = "/api/time"

    private fun fetchKeysAsync(now: Long) {
        if (fetchingKeys || !Net.usable) return
        fetchingKeys = true
        keysTriedAt = now
        io.execute {
            val (code, body) = http("GET", RelayApi.KEYS_PATH, null)
            handler.post { keysAnswered(code, body, System.currentTimeMillis()) }
        }
    }

    private fun keysAnswered(code: Int, body: String?, now: Long) {
        fetchingKeys = false
        keysTriedAt = now
        // 429: the server answered (the advert's "I have internet"), and asks to wait its retryAfter before the next try
        if (code == 429) {
            serverOkAt = now
            val after = try { JSONObject(body ?: "{}").optLong("retryAfter", 60) } catch (_: Exception) { 60L }
            keysRetryAt = now + after.coerceIn(1, 3600) * 1000
            return
        }
        if (code != 200 || body == null) return
        val o = try { JSONObject(body) } catch (_: Exception) { return }
        val k = ServerKeys.parse(o) ?: return
        serverOkAt = now
        keys = k
        keysAt = now
        // null windows: the server could not read the schedule; the kept ones stay
        var changed = false
        if (o.has("windows") && !o.isNull("windows")) {
            val w = SearchWindows.parse(o).after(now)
            changed = w.list != windows.list
            windows = w
            windowsUntil = isoMs(o.str("windowsUntil")) ?: (now + 7 * 86_400_000L)
        }
        saveState()                // first: the alarms are set from the windows kept on disk
        if (changed) app?.let { a -> Main.post { Edition.meshWindowsChanged(a) } }
        evaluate()
    }

    // ===== HTTP (on the caller's thread: io, or the report's) =====

    private fun http(method: String, path: String, body: String?): Pair<Int, String?> {
        val a = app ?: return -1 to null
        return try {
            val base = Config.baseUrl(a)
            val c = Net.open(URL(base + path)) as HttpURLConnection
            c.requestMethod = method
            c.connectTimeout = 15_000
            c.readTimeout = 20_000
            c.setRequestProperty("Accept", "application/json")
            if (body != null) {
                c.doOutput = true
                c.setRequestProperty("Content-Type", "application/json")
                c.setRequestProperty("Origin", base)     // the server takes writes only from its own origin
                c.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val code = c.responseCode
            val text = try { (if (code < 400) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } } catch (_: Exception) { null }
            c.disconnect()
            code to text
        } catch (e: Exception) { Log.i(TAG, "$method $path: ${e.javaClass.simpleName}"); -1 to null }
    }

    // ===== on disk =====

    private fun dirty() {
        if (saveDue) return
        saveDue = true
        handler.postDelayed({ app?.let(::saveStore) }, 2_000)
    }

    private fun saveStore(a: Context) {
        if (!saveDue) return
        saveDue = false
        try {
            val f = File(a.filesDir, STORE_FILE)
            val tmp = File(a.filesDir, "$STORE_FILE.tmp")
            tmp.writeText(store.toJson().toString())
            if (!tmp.renameTo(f)) { f.delete(); tmp.renameTo(f) }
        } catch (e: Exception) { Log.i(TAG, "save: ${e.javaClass.simpleName}") }
    }

    private fun saveState() {
        val a = app ?: return
        prefs(a).edit()
            .putString("keys", keys?.toJson()?.toString()).putString("cert", cert?.raw?.toString())
            .putString("windows", windows.toJson().toString()).putLong("windowsUntil", windowsUntil).putLong("keysAt", keysAt)
            .putBoolean("relayBlocked", relayBlocked).putBoolean("notMember", notMember).putLong("carryPausedUntil", carryPausedUntil)
            .putLong("pausedUntil", pausedUntil).putInt("relayedToday", relayedToday).putString("relayedDay", relayedDay)
            .putInt("lastSentCount", lastSentCount).putLong("lastSentAt", lastSentAt)
            .putString("peers", JSONObject().apply { peers.forEach { (k, v) -> put(k, v) } }.toString())
            .apply()
    }

    private fun load(a: Context) {
        val p = prefs(a)
        fun obj(k: String) = p.getString(k, null)?.let { try { JSONObject(it) } catch (_: Exception) { null } }
        keys = ServerKeys.parse(obj("keys"))
        cert = Cert.parse(obj("cert"))
        windows = SearchWindows.parse(p.getString("windows", null))
        windowsUntil = p.getLong("windowsUntil", 0)
        keysAt = p.getLong("keysAt", 0)
        relayBlocked = p.getBoolean("relayBlocked", false)
        notMember = p.getBoolean("notMember", false)
        // the carry's hour-long stop after E_MESH_SIGNATURE ends with a new start of the app (section 5a)
        carryPausedUntil = 0
        pausedUntil = p.getLong("pausedUntil", 0)
        relayedToday = p.getInt("relayedToday", 0)
        relayedDay = p.getString("relayedDay", "") ?: ""
        lastSentCount = p.getInt("lastSentCount", 0)
        lastSentAt = p.getLong("lastSentAt", 0)
        obj("peers")?.let { o -> for (k in o.keys()) peers[k] = o.optLong(k) }
        store = try { MeshStore.fromJson(File(a.filesDir, STORE_FILE).takeIf { it.exists() }?.readText()?.let(::JSONObject)) } catch (_: Exception) { MeshStore() }
    }

    /** runs on the mesh thread and waits for the answer (at most 5 seconds); from the mesh thread itself, at once */
    private fun <T> onMesh(block: () -> T): T? {
        if (Thread.currentThread() === thread) return block()
        var out: T? = null
        val done = CountDownLatch(1)
        handler.post { try { out = block() } finally { done.countDown() } }
        return if (done.await(5, TimeUnit.SECONDS)) out else null
    }
}
