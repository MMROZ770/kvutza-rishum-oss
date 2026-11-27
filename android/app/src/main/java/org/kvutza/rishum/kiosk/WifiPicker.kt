package org.kvutza.rishum.kiosk

import android.app.Activity
import android.app.AlertDialog
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color
import android.graphics.Typeface
import android.net.wifi.ScanResult
import android.net.wifi.SupplicantState
import android.net.wifi.WifiConfiguration
import android.net.wifi.WifiManager
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.text.InputType
import android.text.method.PasswordTransformationMethod
import android.text.method.SingleLineTransformationMethod
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.kvutza.rishum.BuildConfig
import org.kvutza.rishum.Main
import org.kvutza.rishum.Prefs
import org.kvutza.rishum.R
import org.kvutza.rishum.WebHost
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Wi-Fi without the release code (the user asked for it): a registrar on a locked tablet picks a network and types its
 * password, and nothing else opens. The system's Wi-Fi settings cannot be offered in lock task mode without opening all of
 * Settings, so a device-owner tablet gets this small picker of its own (a device owner may still add networks on Android 10+).
 * Anywhere else (a phone, a tablet that is not managed) the button opens the system's own Wi-Fi panel.
 * The phone edition has neither the picker nor its permissions (location, Wi-Fi changes): always the system's panel there.
 */
object Wifi {
    fun open(activity: Activity) {
        if (!BuildConfig.PHONE && Kiosk.isOwner(activity)) WifiPicker(activity).show() else systemPanel(activity)
    }

    private fun systemPanel(a: Activity) {
        val panel = if (Build.VERSION.SDK_INT >= 29) Intent(Settings.Panel.ACTION_WIFI) else Intent(Settings.ACTION_WIFI_SETTINGS)
        try { a.startActivity(panel) } catch (_: Exception) { try { a.startActivity(Intent(Settings.ACTION_WIFI_SETTINGS)) } catch (_: Exception) { } }
    }

    private fun wm(ctx: Context) = ctx.applicationContext.getSystemService(WifiManager::class.java)

    // round 22: the window of a password shown from "פרטים", closed when the picker closes, the app leaves the screen
    // (MainActivity.onPause, also the screen going off) or the tablet locks (Signin.lockDown)
    private var secret: java.lang.ref.WeakReference<AlertDialog>? = null
    internal fun holdSecret(d: AlertDialog) { secret = java.lang.ref.WeakReference(d) }
    fun closeSecrets() = Main.post {          // lockDown may come from the page's thread ("יציאה")
        secret?.get()?.let { if (it.isShowing) try { it.dismiss() } catch (_: Exception) { } }
        secret = null
    }

    /** The network the tablet is on, for the devices screen (null when Wi-Fi is off or Android hides the name) */
    @Suppress("DEPRECATION")
    fun currentSsid(ctx: Context): String? = if (BuildConfig.PHONE) null else try {
        val info = wm(ctx)?.connectionInfo
        val name = info?.ssid?.removeSurrounding("\"")
        when {
            info == null || info.networkId == -1 -> null
            name.isNullOrEmpty() || name == "<unknown ssid>" ->
                savedNetworks(ctx).firstOrNull { it.networkId == info.networkId }?.SSID?.removeSurrounding("\"")
            else -> name
        }
    } catch (_: Exception) { null }

    /** Networks saved on the tablet. A device owner may read them on most versions; otherwise only those this app added. */
    @Suppress("DEPRECATION")
    fun savedNetworks(ctx: Context): List<WifiConfiguration> {
        if (BuildConfig.PHONE) return emptyList()
        val w = wm(ctx) ?: return emptyList()
        try { w.configuredNetworks?.let { if (it.isNotEmpty()) return it } } catch (_: Exception) { }
        if (Build.VERSION.SDK_INT >= 31) try { return w.callerConfiguredNetworks } catch (_: Exception) { }
        return emptyList()
    }
}

internal enum class Sec { OPEN, OWE, WEP, PSK, SAE, EAP }

private class WifiNet(val ssid: String, val sec: Sec, val level: Int)

/**
 * Round 22 (APK 1.6.1): did the join the picker asked for work? Pure (JVM tests), from what Android says at the moment.
 * - JOINED: Android finished joining (supplicant COMPLETED: the password was accepted) through the network added here.
 * - ON_NETWORK: on the requested name, through another saved copy (or Android hides the id): joined, but the password typed here
 *   is not known to work, so it is neither kept nor shared. Not when the tablet was on that name already when asked (the old
 *   connection may not have dropped yet).
 * - FAILED: the password was refused: an authentication error with no join for AUTH_GRACE_MS after it (Android tries again by
 *   itself, and a first attempt that fails is common), or one seen before TIMEOUT_MS ran out. Only this undoes the attempt.
 * - SLOW: TIMEOUT_MS with no join and no authentication error: only slow (out of range, a weak signal). Nothing is undone: the
 *   new password stays saved and Android goes on trying it.
 * - WAIT: anything in between (scanning, associating, the old network still up).
 * A join that is complete wins over everything else, also after an error or past the time limit.
 */
internal object Join {
    enum class Outcome { WAIT, JOINED, ON_NETWORK, FAILED, SLOW }
    const val TIMEOUT_MS = 30_000L
    const val AUTH_GRACE_MS = 8_000L

    fun decide(pendingId: Int, pendingSsid: String, startSsid: String?, connectedId: Int, connectedSsid: String?, completed: Boolean,
               elapsedMs: Long, sinceAuthErrorMs: Long?): Outcome = when {
        completed && pendingId >= 0 && connectedId == pendingId -> Outcome.JOINED
        completed && connectedSsid != null && connectedSsid == pendingSsid && startSsid != pendingSsid -> Outcome.ON_NETWORK
        sinceAuthErrorMs != null && sinceAuthErrorMs >= AUTH_GRACE_MS -> Outcome.FAILED
        elapsedMs >= TIMEOUT_MS && sinceAuthErrorMs != null -> Outcome.FAILED
        elapsedMs >= TIMEOUT_MS -> Outcome.SLOW
        else -> Outcome.WAIT
    }
}

/**
 * Round 22 (APK 1.6.1, the user's decision): a new password for a network already saved on the tablet. Pure (JVM tests).
 * Anyone can reach the picker on a locked tablet, and the attempt replaces the saved network (addNetwork drops it first): so it
 * takes the personal code of someone on the code screen, as "פרטים" does. When the app does not know the saved password, it
 * cannot put it back after a wrong one: a warning first. A network that is not saved: nothing, as before.
 */
internal object Replace {
    enum class Need { NOTHING, CODE, WARN_THEN_CODE }

    fun need(saved: Boolean, passwordKnown: Boolean, authorized: Boolean): Need = when {
        !saved || authorized -> Need.NOTHING
        passwordKnown -> Need.CODE
        else -> Need.WARN_THEN_CODE
    }
}

/**
 * Round 22 (APK 1.6.1): what a failed join undoes. Pure (JVM tests). Only what this attempt added goes:
 * - addedId: the id addNetwork gave in this attempt (null: a saved network was only switched to, so nothing is removed).
 * - idsBefore: the saved ids before the attempt. An id among them is a network saved before (Android updated it in place instead
 *   of adding one): never removed here.
 * - replacedName / knownBefore: a saved network of that name was replaced by this attempt (addNetwork drops an old copy first),
 *   and the app knew its password: it is put back.
 */
internal object JoinCleanup {
    data class Plan(val remove: Int?, val restore: Boolean)

    fun afterFailure(addedId: Int?, idsBefore: Set<Int>, replacedName: Boolean, knownBefore: Boolean): Plan = when {
        addedId == null || addedId < 0 -> Plan(null, false)
        addedId in idsBefore -> Plan(null, false)
        else -> Plan(addedId, replacedName && knownBefore)
    }
}

/**
 * Round 22 (APK 1.6.1, review): one join, decided from what Android says (Join.decide). Pure (JVM tests). It goes on until the
 * outcome is known, whatever happens to the picker; once known, later broadcasts change nothing.
 */
internal class JoinTrack(val pendingId: Int, val pendingSsid: String, val startSsid: String?, val startedAt: Long) {
    var authErrorAt: Long? = null
        private set
    var outcome = Join.Outcome.WAIT
        private set
    val decided get() = outcome != Join.Outcome.WAIT

    /** Android reported an authentication error (the last one counts: Android retries) */
    fun authError(now: Long) { if (!decided) authErrorAt = now }

    fun check(now: Long, connectedId: Int, connectedSsid: String?, completed: Boolean): Join.Outcome {
        if (!decided) outcome = Join.decide(pendingId, pendingSsid, startSsid, connectedId, connectedSsid, completed, now - startedAt, authErrorAt?.let { now - it })
        return outcome
    }
}

/**
 * APK 1.6.2 (HANDOFF 4.3): one join at a time. Before, a second pick while a join was still undecided replaced it in JoinWatch:
 * the first was dropped without its cleanup (a wrong password it added stayed saved), and a late authentication error of the
 * first was counted against the second. Now a join that is not decided is followed to its end (at most TIMEOUT_MS, 30 seconds:
 * Join.decide gives FAILED or SLOW by then, whatever the authentication error's grace), with its own cleanup, and a new one is
 * refused meanwhile: the picker says so. Pure (JVM tests).
 */
internal object JoinGate {
    fun mayStart(pending: JoinTrack?): Boolean = pending == null || pending.decided
}

/**
 * Round 22 (APK 1.6.1, review): the join the picker asked for, followed at the app's level until its outcome is known.
 * Before, closing the picker right after "התחברות" stopped listening to Android's broadcasts while the 1.5-second check went on:
 * an authentication error was missed, the join ended as only slow, and the wrong password stayed saved (and a saved network it
 * had replaced was not put back, even when WifiVault knew its password). Now:
 * - The receiver is on the application context, registered while a join is undecided, and dropped once the outcome is known.
 *   It holds no Activity; the open picker is held weakly (Screen) and only told, and a closed one is not kept.
 * - The outcome's work is done here, picker or not: a join that worked clears the "failed lately" mark and (through the network
 *   added here) keeps and shares the password; an authentication error undoes the attempt (JoinCleanup) and marks it; slow does
 *   nothing. The message goes to the open picker, or else to the screen shown now (WebHost.currentActivity).
 */
internal object JoinWatch {
    /**
     * A join asked for: the network, the network the tablet was on then, and (a password typed in the picker) what a failure
     * needs to undo exactly this attempt: the id addNetwork gave, the saved ids before it, whether a saved network of that name
     * was replaced, and its password if the app knew it. No Activity in it.
     */
    class Attempt(val ssid: String, val id: Int, val sec: Sec? = null, val password: String? = null, val hidden: Boolean = false,
                  startSsid: String? = null, val addedId: Int? = null, val idsBefore: Set<Int> = emptySet(),
                  val replacedName: Boolean = false, val knownBefore: WifiVault.Known? = null) {
        val track = JoinTrack(id, ssid, startSsid, SystemClock.uptimeMillis())
        /** a password typed in this attempt (not a saved network switched to, not an open one) */
        val typedPassword get() = addedId != null && password != null
    }

    /** the open picker: its status line, and its own messages (false: closed after all, the screen shown now gets them) */
    interface Screen {
        fun onChange()
        fun onOutcome(a: Attempt, outcome: Join.Outcome): Boolean
    }

    @Volatile var attempt: Attempt? = null
        private set
    private var screen: java.lang.ref.WeakReference<Screen>? = null
    private var receiver: BroadcastReceiver? = null

    fun watch(s: Screen) { screen = java.lang.ref.WeakReference(s) }
    fun unwatch(s: Screen) { if (screen?.get() === s) screen = null }

    /** a join not decided yet (APK 1.6.2: no other may start until it is: JoinGate) */
    val busy get() = !JoinGate.mayStart(attempt?.track)

    /** false: another join is still undecided, and this one was not started (JoinGate) */
    fun start(ctx: Context, a: Attempt): Boolean {
        if (busy) return false
        val app = ctx.applicationContext
        attempt = a
        listen(app)
        poll(app, a)
        return true
    }

    private fun listen(app: Context) {
        if (receiver != null) return
        val r = object : BroadcastReceiver() {
            override fun onReceive(c: Context, i: Intent) {
                if (isInitialStickyBroadcast) return       // the last one from before this join (a sticky broadcast): not about it
                // an authentication error is only noted; Android retries, and the network often joins on the next attempt
                if (i.action == WifiManager.SUPPLICANT_STATE_CHANGED_ACTION &&
                    i.getIntExtra(WifiManager.EXTRA_SUPPLICANT_ERROR, 0) == WifiManager.ERROR_AUTHENTICATING) attempt?.track?.authError(SystemClock.uptimeMillis())
                check(app)
            }
        }
        receiver = r
        val f = IntentFilter().apply {
            addAction(WifiManager.SUPPLICANT_STATE_CHANGED_ACTION)
            addAction(WifiManager.NETWORK_STATE_CHANGED_ACTION)
        }
        if (Build.VERSION.SDK_INT >= 33) app.registerReceiver(r, f, Context.RECEIVER_NOT_EXPORTED) else app.registerReceiver(r, f)
    }

    private fun unlisten(app: Context) {
        receiver?.let { try { app.unregisterReceiver(it) } catch (_: Exception) { } }
        receiver = null
    }

    /** the state every 1.5 seconds too, not only on broadcasts (which may not come) */
    private fun poll(app: Context, a: Attempt) {
        Main.later(1_500) { if (attempt === a) { check(app); if (attempt === a) poll(app, a) } }
    }

    @Suppress("DEPRECATION")
    private fun check(app: Context) {
        val a = attempt ?: return
        val wm = app.getSystemService(WifiManager::class.java)
        val info = try { wm?.connectionInfo } catch (_: Exception) { null }
        val ssid = info?.ssid?.removeSurrounding("\"")?.takeIf { it.isNotEmpty() && it != "<unknown ssid>" }
        val outcome = a.track.check(SystemClock.uptimeMillis(), info?.networkId ?: -1, ssid, info?.supplicantState == SupplicantState.COMPLETED)
        if (outcome == Join.Outcome.WAIT) { screen?.get()?.onChange(); return }
        attempt = null
        unlisten(app)
        when (outcome) {
            Join.Outcome.JOINED, Join.Outcome.ON_NETWORK -> {
                WifiFailures.joined(app, a.ssid)
                // the password typed here is known to work only when the tablet joined through the network added here
                if (outcome == Join.Outcome.JOINED) a.sec?.let {
                    SharedWifi.joined(app, a.ssid, it, a.password, a.hidden)      // round 21: shared once it reaches the internet
                    WifiVault.typed(app, a.ssid, it, a.password, a.hidden)        // round 22: its password works ("פרטים")
                }
            }
            Join.Outcome.FAILED -> {
                // only what this attempt added goes; a saved network it replaced comes back when the app knows its password
                val known = a.knownBefore?.let { it.password != null || it.sec == "open" || it.sec == "owe" } == true
                val plan = JoinCleanup.afterFailure(a.addedId, a.idsBefore, a.replacedName, known)
                plan.remove?.let { id -> try { wm?.removeNetwork(id) } catch (_: Exception) { } }
                if (plan.restore) a.knownBefore?.let { restore(app, it) }
                WifiFailures.failed(app, a.ssid)
            }
            else -> Unit        // SLOW: the new password stays saved and Android goes on trying it
        }
        if (screen?.get()?.onOutcome(a, outcome) != true) elsewhere(a, outcome)
    }

    /** a saved network the attempt replaced, back with the password the app knew for it; Android rejoins it by itself */
    private fun restore(app: Context, k: WifiVault.Known) {
        val sec = Sec.entries.firstOrNull { it.name.lowercase() == k.sec } ?: return
        val id = try { addNetwork(app, k.ssid, sec, k.password, k.hidden) } catch (_: Exception) { -1 }
        if (id >= 0) try { app.getSystemService(WifiManager::class.java)?.enableNetwork(id, false) } catch (_: Exception) { }
    }

    /** the picker closed before the outcome: its message on the screen shown now (failed: with a way back to the picker) */
    private fun elsewhere(a: Attempt, outcome: Join.Outcome) {
        val act = WebHost.currentActivity()?.takeIf { !it.isFinishing && !it.isDestroyed } ?: return
        val text = when (outcome) {
            Join.Outcome.FAILED -> act.getString(if (a.typedPassword) R.string.wifi_failed_typed else R.string.wifi_failed, a.ssid)
            Join.Outcome.SLOW -> act.getString(if (a.typedPassword) R.string.wifi_slow_typed else R.string.wifi_slow, a.ssid)
            else -> return
        }
        val b = AlertDialog.Builder(act).setMessage(text).setPositiveButton(android.R.string.ok, null)
        if (outcome == Join.Outcome.FAILED) b.setNeutralButton(R.string.offline_wifi) { _, _ -> Wifi.open(act) }
        b.show()
    }
}

/**
 * Joins that failed in the picker, by network name, for a week: the next tap on a saved one offers a new password first.
 * Kept in the app's preferences ("wifiFailed": { "<ssid>": <ms> }). Round 22: a join that works clears its mark, whatever made
 * it: the picker, Android rejoining by itself, a shared network (the picker while open, and Heartbeat's report every minute).
 */
internal object WifiFailures {
    private const val KEY = "wifiFailed"
    const val KEEP_MS = 7 * 86_400_000L

    // ===== pure (JVM tests) =====
    fun marked(map: JSONObject, ssid: String, now: Long) = map.has(ssid) && now - map.optLong(ssid, 0) < KEEP_MS
    fun mark(map: JSONObject, ssid: String, now: Long): JSONObject = JSONObject(map.toString()).put(ssid, now)
    /** without this network's mark; null when it had none (nothing to write) */
    fun cleared(map: JSONObject, ssid: String): JSONObject? = if (!map.has(ssid)) null else JSONObject(map.toString()).apply { remove(ssid) }

    // ===== on the tablet =====
    private fun load(ctx: Context) = try { JSONObject(Prefs.of(ctx).getString(KEY, null) ?: "{}") } catch (_: Exception) { JSONObject() }
    private fun save(ctx: Context, map: JSONObject) = Prefs.of(ctx).edit().putString(KEY, map.toString()).apply()

    fun lately(ctx: Context, ssid: String) = marked(load(ctx), ssid, System.currentTimeMillis())
    @Synchronized fun failed(ctx: Context, ssid: String) = save(ctx, mark(load(ctx), ssid, System.currentTimeMillis()))
    @Synchronized fun joined(ctx: Context, ssid: String?) {
        if (BuildConfig.PHONE || ssid.isNullOrEmpty()) return
        cleared(load(ctx), ssid)?.let { save(ctx, it) }
    }
}

@Suppress("DEPRECATION")
private class WifiPicker(private val act: Activity) {
    private val app = act.applicationContext
    private val wm = app.getSystemService(WifiManager::class.java)
    private val status = TextView(act)
    // APK 1.6.2: the rows are built again only when what they show changed, and never under a finger (a tap was lost when the
    // list was rebuilt between the touch and the lift: the poll every 1.5 seconds and every Wi-Fi broadcast rebuilt it)
    private val list = TouchList(act).apply { orientation = LinearLayout.VERTICAL; onRelease = { if (redrawWaiting) { redrawWaiting = false; render() } } }
    private var listKey: String? = null
    private var redrawWaiting = false
    private var dialog: AlertDialog? = null
    private lateinit var refreshButton: Button
    private lateinit var offButton: Button
    private lateinit var otherButton: Button
    private var receiver: BroadcastReceiver? = null
    private var results: List<WifiNet> = emptyList()
    private var scanning = false

    /**
     * Round 22 (review): the join itself is followed by JoinWatch, at the app's level, until its outcome is known, also after the
     * picker closes. The picker only shows it while open (held weakly there, so a closed screen is not kept).
     */
    private val screen = object : JoinWatch.Screen {
        override fun onChange() = render()
        override fun onOutcome(a: JoinWatch.Attempt, outcome: Join.Outcome): Boolean {
            if (dialog == null || act.isFinishing || act.isDestroyed) return false        // closed: JoinWatch tells the current screen
            render()
            when (outcome) {
                Join.Outcome.JOINED, Join.Outcome.ON_NETWORK -> {
                    status.text = act.getString(R.string.wifi_connected_ok, a.ssid)
                    status.setTextColor(good)
                    Main.later(1_800) { dialog?.dismiss() }
                }
                Join.Outcome.FAILED -> failedMessage(a)
                Join.Outcome.SLOW -> message(act.getString(if (a.typedPassword) R.string.wifi_slow_typed else R.string.wifi_slow, a.ssid))
                Join.Outcome.WAIT -> Unit
            }
            return true
        }
    }

    private fun dp(v: Int) = (v * act.resources.displayMetrics.density).toInt()
    private val ink = Color.parseColor("#1F2A22")
    private val muted = Color.parseColor("#5E6A60")
    private val good = Color.parseColor("#2E7D4F")
    private val bad = Color.parseColor("#A12C2C")

    fun show() {
        val content = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            layoutDirection = View.LAYOUT_DIRECTION_RTL
            setPadding(dp(20), dp(4), dp(20), 0)
        }
        status.apply { textSize = 15f; setTextColor(ink); setPadding(0, 0, 0, dp(8)) }
        content.addView(status)
        // "search again" and "another network" keep the picker open, so they are in the content (one row under the status, always
        // visible), not dialog buttons
        refreshButton = smallButton(R.string.wifi_refresh) { scan() }
        otherButton = smallButton(R.string.wifi_other) { if (!busy()) askOther() }
        // round 15: Wi-Fi off altogether (a device owner may), e.g. to check that registration works offline; on again below
        offButton = smallButton(R.string.wifi_turn_off) { try { wm?.isWifiEnabled = false } catch (_: Exception) { }; Main.later(1_500) { render() } }
        content.addView(LinearLayout(act).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutDirection = View.LAYOUT_DIRECTION_RTL
            addView(refreshButton); addView(otherButton); addView(offButton)
        })
        // the list scrolls inside a part of the screen, so the dialog fits a phone 240dp wide and 430dp tall
        content.addView(CappedScroll(act) {
            val m = act.resources.displayMetrics
            (m.heightPixels * (if (m.heightPixels / m.density < 600) 0.30 else 0.45)).toInt()
        }.apply { addView(list) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        val d = AlertDialog.Builder(act)
            .setTitle(R.string.wifi_title)
            .setView(content)
            .setPositiveButton(R.string.wifi_close, null)
            .create()
        d.setOnDismissListener { stop() }
        dialog = d
        JoinWatch.watch(screen)
        listen()
        d.show()
        results = fromScan(wm?.scanResults.orEmpty())
        render()
        scan()
    }

    private fun listen() {
        val r = object : BroadcastReceiver() {
            override fun onReceive(c: Context, i: Intent) {
                if (i.action == WifiManager.SCAN_RESULTS_AVAILABLE_ACTION) { scanning = false; results = fromScan(wm?.scanResults.orEmpty()) }
                // round 22: the join's own broadcasts (and its authentication errors) are JoinWatch's, which outlives the picker
                render()
            }
        }
        receiver = r
        val f = IntentFilter().apply {
            addAction(WifiManager.SCAN_RESULTS_AVAILABLE_ACTION)
            addAction(WifiManager.NETWORK_STATE_CHANGED_ACTION)
            addAction(WifiManager.WIFI_STATE_CHANGED_ACTION)
        }
        if (Build.VERSION.SDK_INT >= 33) app.registerReceiver(r, f, Context.RECEIVER_NOT_EXPORTED) else app.registerReceiver(r, f)
    }

    private fun stop() {
        receiver?.let { try { app.unregisterReceiver(it) } catch (_: Exception) { } }
        receiver = null
        dialog = null
        listKey = null
        JoinWatch.unwatch(screen)    // round 22: a join under way goes on being followed (JoinWatch), without this screen
        Wifi.closeSecrets()          // round 22: a password shown from "פרטים" goes with the picker
    }

    private fun scan() {
        if (wm?.isWifiEnabled != true) { render(); return }
        scanning = try { wm.startScan() } catch (_: Exception) { false }
        render()
        // a scan may be refused (Android allows a few per two minutes): the last results stay on screen
        Main.later(8_000) { if (scanning) { scanning = false; results = fromScan(wm.scanResults.orEmpty()); render() } }
    }

    /** one row per network name, the strongest signal; hidden names left out */
    private fun fromScan(raw: List<ScanResult>): List<WifiNet> = raw
        .mapNotNull { r ->
            val ssid = if (Build.VERSION.SDK_INT >= 33) r.wifiSsid?.toString()?.removeSurrounding("\"") else r.SSID
            if (ssid.isNullOrBlank()) null else WifiNet(ssid, secOf(r.capabilities ?: ""), r.level)
        }
        .groupBy { it.ssid }.map { (_, v) -> v.maxBy { it.level } }

    private fun secOf(c: String) = when {
        "EAP" in c -> Sec.EAP
        "PSK" in c -> Sec.PSK          // also WPA2/WPA3 transition networks
        "SAE" in c -> Sec.SAE
        "WEP" in c -> Sec.WEP
        "OWE" in c -> Sec.OWE
        else -> Sec.OPEN
    }

    private fun render() {
        dialog ?: return
        val on = wm?.isWifiEnabled == true
        val current = Wifi.currentSsid(app)
        WifiFailures.joined(app, current)          // round 22: on it now, however it got there: no "failed lately" mark
        val pending = JoinWatch.attempt
        status.text = when {
            pending != null -> act.getString(R.string.wifi_connecting, pending.ssid)
            !on -> act.getString(R.string.wifi_off)
            current != null -> act.getString(R.string.wifi_connected_to, current)
            else -> act.getString(R.string.wifi_not_connected)
        }
        status.setTextColor(if (current != null && pending == null) good else ink)
        refreshButton.isEnabled = on
        otherButton.isEnabled = on
        offButton.visibility = if (on) View.VISIBLE else View.GONE
        val saved = if (on) Wifi.savedNetworks(app).mapNotNull { it.SSID?.removeSurrounding("\"") }.toSet() else emptySet()
        val rows = if (!on) emptyList() else results.sortedWith(compareByDescending<WifiNet> { it.ssid == current }.thenByDescending { it.ssid in saved }.thenByDescending { it.level })
        // Android lists networks only to an app with the location permission. A tablet managed through the QR code grants it
        // to the app; one set up otherwise (adb) may not, and then a network is added by its name ("another network")
        val canList = app.checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION) == android.content.pm.PackageManager.PERMISSION_GRANTED
        // APK 1.6.2: the same rows as now: nothing to build (the status line above is enough); under a finger: after the lift
        val key = buildString {
            append(on).append('|').append(scanning).append('|').append(canList)
            for (n in rows) append('|').append(n.ssid).append(':').append(n.sec).append(':').append(WifiManager.calculateSignalLevel(n.level, 3))
                .append(':').append(n.ssid == current).append(':').append(n.ssid in saved)
        }
        if (key == listKey) return
        if (list.touching) { redrawWaiting = true; return }
        listKey = key
        list.removeAllViews()
        if (!on) {
            list.addView(Button(act).apply {
                setText(R.string.wifi_turn_on); isAllCaps = false
                setOnClickListener { try { wm?.isWifiEnabled = true } catch (_: Exception) { }; Main.later(2_500) { scan() } }
            })
            return
        }
        if (rows.isEmpty()) {
            list.addView(TextView(act).apply {
                text = act.getString(if (!canList) R.string.wifi_no_list else if (scanning) R.string.wifi_scanning else R.string.wifi_none_found)
                setTextColor(muted); textSize = 14f; setPadding(0, dp(8), 0, dp(8))
            })
            return
        }
        for (n in rows) list.addView(row(n, n.ssid == current, n.ssid in saved))
        if (scanning) list.addView(TextView(act).apply { setText(R.string.wifi_scanning); setTextColor(muted); textSize = 13f; setPadding(0, dp(6), 0, 0) })
    }

    private fun smallButton(text: Int, onClick: () -> Unit) = Button(act, null, android.R.attr.borderlessButtonStyle).apply {
        setText(text); isAllCaps = false; textSize = 14f; setTextColor(Color.parseColor("#334237")); maxLines = 1
        minWidth = 0; minimumWidth = 0; setPadding(dp(8), 0, dp(8), 0)
        setOnClickListener { onClick() }
    }

    private fun row(n: WifiNet, isCurrent: Boolean, isSaved: Boolean): View {
        val bars = WifiManager.calculateSignalLevel(n.level, 3)
        val detail = listOfNotNull(
            if (isCurrent) act.getString(R.string.wifi_current) else if (isSaved) act.getString(R.string.wifi_saved) else null,
            act.getString(if (n.sec == Sec.OPEN || n.sec == Sec.OWE) R.string.wifi_open else R.string.wifi_secured),
            act.getString(when (bars) { 2 -> R.string.wifi_signal_strong; 1 -> R.string.wifi_signal_medium; else -> R.string.wifi_signal_weak }),
        ).joinToString(" · ")
        val texts = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            addView(TextView(act).apply { text = n.ssid; textSize = 16f; setTextColor(ink); setTypeface(typeface, Typeface.BOLD); textDirection = View.TEXT_DIRECTION_FIRST_STRONG })
            addView(TextView(act).apply { text = detail; textSize = 13f; setTextColor(if (isCurrent) good else muted) })
        }
        return LinearLayout(act).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(56)
            setPadding(dp(4), dp(6), dp(4), dp(6))
            val ripple = TypedValue().also { act.theme.resolveAttribute(android.R.attr.selectableItemBackground, it, true) }
            setBackgroundResource(ripple.resourceId)
            addView(ImageView(act).apply {
                setImageResource(R.drawable.ic_wifi)
                alpha = when (bars) { 2 -> 1f; 1 -> 0.7f; else -> 0.4f }
                setColorFilter(if (isCurrent) good else ink)
            }, LinearLayout.LayoutParams(dp(24), dp(24)).apply { marginEnd = dp(14) })
            addView(texts, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            // round 22, deploy 7 (APK 1.6.1): the details of a saved network, its password after a personal code
            if (isSaved || isCurrent) addView(smallButton(R.string.wifi_details) { details(n) })
            isClickable = true
            setOnClickListener { pick(n, isCurrent, isSaved) }
        }
    }

    /**
     * "פרטים" (round 22, deploy 7): the password of a saved network, if the app knows it (WifiVault: typed here, or shared by the
     * server), after the personal code of someone on this tablet's code screen (signin/CodeDialog.kt, checked also offline).
     * Logged before it shows (who, which network, when) and sent to the server in the next report. An open network, or one whose
     * password the app does not know (saved in Android's settings, which never tells it), has nothing secret: said without a code.
     */
    private fun details(n: WifiNet) {
        val known = WifiVault.known(app, n.ssid)
        when {
            n.sec == Sec.OPEN || n.sec == Sec.OWE -> info(n.ssid, act.getString(R.string.wifi_details_open))
            known?.password == null -> info(n.ssid, act.getString(R.string.wifi_details_unknown))
            else -> org.kvutza.rishum.signin.CodeDialog.whoThenCode(act, act.getString(R.string.wifi_details_code, n.ssid)) { who ->
                if (!WifiVault.revealed(app, who, n.ssid)) message(act.getString(R.string.wifi_details_log_failed))
                else showPassword(n.ssid, known.password, known.fromServer, who.name)
            }
        }
    }

    private fun info(ssid: String, text: String) {
        AlertDialog.Builder(act).setTitle(ssid).setMessage(text).setPositiveButton(R.string.wifi_close, null).show()
    }

    /**
     * The password, large and left to right; no screenshot of this window (FLAG_SECURE). It closes after a minute, and (round 22)
     * also when the picker closes, the app leaves the screen (the screen going off too) or the tablet locks (Wifi.closeSecrets).
     */
    private fun showPassword(ssid: String, password: String, shared: Boolean, who: String) {
        val box = box(
            TextView(act).apply { setText(R.string.wifi_password); textSize = 14f; setTextColor(muted) },
            TextView(act).apply {
                text = password; textSize = 24f; setTextColor(ink); typeface = Typeface.MONOSPACE
                // left to right, aligned to the right edge under its label (the dialog is right to left)
                textDirection = View.TEXT_DIRECTION_LTR; textAlignment = View.TEXT_ALIGNMENT_VIEW_START
                setPadding(0, dp(4), 0, dp(10))
            },
            TextView(act).apply { setText(if (shared) R.string.wifi_details_shared else R.string.wifi_details_typed); textSize = 14f; setTextColor(muted) },
            TextView(act).apply { text = act.getString(R.string.wifi_details_logged, who); textSize = 14f; setTextColor(muted); setPadding(0, dp(6), 0, dp(4)) },
        )
        val d = AlertDialog.Builder(act).setTitle(ssid).setView(box).setPositiveButton(R.string.wifi_close, null).create()
        d.window?.setFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE, android.view.WindowManager.LayoutParams.FLAG_SECURE)
        d.show()
        Wifi.holdSecret(d)
        Main.later(60_000) { if (d.isShowing) try { d.dismiss() } catch (_: Exception) { } }
    }

    private fun pick(n: WifiNet, isCurrent: Boolean, isSaved: Boolean) {
        if (isCurrent || busy()) return
        when {
            n.sec == Sec.EAP -> message(act.getString(R.string.wifi_enterprise))
            // round 22: an open network already saved is joined as it is (nothing to replace)
            n.sec == Sec.OPEN || n.sec == Sec.OWE -> savedId(n.ssid)?.let { switchTo(n.ssid, it) } ?: connect(n.ssid, n.sec, null, false)
            isSaved -> savedId(n.ssid)?.let { savedChoice(n, it) } ?: askPassword(n.ssid, n.sec)
            else -> askPassword(n.ssid, n.sec)
        }
    }

    /**
     * Round 22 (APK 1.6.1): a saved network may hold a wrong password (typed in Android's settings, or changed on the router since):
     * a tap offers both, joining with the saved password and typing a new one, every time. When a join to it failed here lately,
     * "החלפת סיסמה" comes first and the message says so.
     */
    private fun savedChoice(n: WifiNet, id: Int) {
        val failedBefore = failedLately(n.ssid)
        val join = { switchTo(n.ssid, id) }
        // round 22: a personal code first (and a warning when the saved password is unknown): guardReplace
        val change = { guardReplace(n.ssid) { askPassword(n.ssid, n.sec, authorized = true) } }
        val b = AlertDialog.Builder(act).setTitle(n.ssid).setMessage(if (failedBefore) R.string.wifi_saved_failed else R.string.wifi_saved_choice)
        if (failedBefore) b.setPositiveButton(R.string.wifi_change_password) { _, _ -> change() }.setNeutralButton(R.string.wifi_connect) { _, _ -> join() }
        else b.setPositiveButton(R.string.wifi_connect) { _, _ -> join() }.setNeutralButton(R.string.wifi_change_password) { _, _ -> change() }
        b.setNegativeButton(R.string.cancel, null).show()
    }

    /**
     * Round 22 (the user's decision): before a new password replaces a saved network (Replace.need). A warning when the app does
     * not know the saved password, then the personal code of someone on the code screen, in the same window and with the same
     * block as "פרטים" (CodeDialog.whoThenCode). A network that is not saved: straight on.
     */
    private fun guardReplace(ssid: String, then: () -> Unit) {
        val k = WifiVault.known(app, ssid)
        val known = k != null && (k.password != null || k.sec == "open" || k.sec == "owe")
        val askCode = {
            org.kvutza.rishum.signin.CodeDialog.whoThenCode(act, act.getString(R.string.wifi_replace_code, ssid),
                who = R.string.wifi_replace_who, none = R.string.wifi_replace_no_codes) { then() }
        }
        when (Replace.need(saved = savedId(ssid) != null, passwordKnown = known, authorized = false)) {
            Replace.Need.NOTHING -> then()
            Replace.Need.CODE -> askCode()
            Replace.Need.WARN_THEN_CODE -> AlertDialog.Builder(act).setTitle(ssid).setMessage(R.string.wifi_replace_warning)
                .setPositiveButton(R.string.yes_continue) { _, _ -> askCode() }
                .setNegativeButton(R.string.cancel, null).show()
        }
    }

    private fun failedLately(ssid: String) = WifiFailures.lately(app, ssid)

    /**
     * APK 1.6.2: a join is still undecided (JoinGate): said, and nothing else starts. Checked at every way into a join (a tap on a
     * network, "רשת אחרת…", and again just before a network is added or switched to, since a window asked earlier may confirm now).
     */
    private fun busy(): Boolean {
        val a = JoinWatch.attempt ?: return false
        if (!JoinWatch.busy) return false
        message(act.getString(R.string.wifi_busy, a.ssid))
        return true
    }

    /**
     * A password field, hidden until "הצגת הסיסמה" is ticked (every password field of the picker: a listed network and "רשת אחרת…").
     * Round 22 (APK 1.6.1): isSingleLine came after the input type and showed the password: setSingleLine puts its own
     * transformation in place of the password's. Now it comes first, and the hiding is set by name last.
     */
    private fun passwordField(hint: Int) = EditText(act).apply {
        isSingleLine = true
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        transformationMethod = PasswordTransformationMethod.getInstance()
        setHint(hint)
        textDirection = View.TEXT_DIRECTION_LTR
    }

    private fun showToggle(field: EditText) = CheckBox(act).apply {
        setText(R.string.wifi_show_password)
        isChecked = false
        setOnCheckedChangeListener { _, on ->
            field.inputType = InputType.TYPE_CLASS_TEXT or (if (on) InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD else InputType.TYPE_TEXT_VARIATION_PASSWORD)
            field.transformationMethod = if (on) SingleLineTransformationMethod.getInstance() else PasswordTransformationMethod.getInstance()
            field.setSelection(field.text.length)
        }
    }

    private fun box(vararg views: View) = LinearLayout(act).apply {
        orientation = LinearLayout.VERTICAL
        layoutDirection = View.LAYOUT_DIRECTION_RTL
        setPadding(dp(20), dp(8), dp(20), 0)
        for (v in views) addView(v)
    }

    /** authorized: the personal code for replacing a saved network was already given (guardReplace) */
    private fun askPassword(ssid: String, sec: Sec, hidden: Boolean = false, authorized: Boolean = false) {
        val field = passwordField(R.string.wifi_password)
        val error = TextView(act).apply { setTextColor(bad); textSize = 13f; visibility = View.GONE }
        val d = AlertDialog.Builder(act).setTitle(act.getString(R.string.wifi_password_for, ssid))
            .setView(box(field, showToggle(field), error))
            .setPositiveButton(R.string.wifi_connect, null)
            .setNegativeButton(R.string.cancel, null).create()
        d.setOnShowListener {
            d.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val pw = field.text.toString()
                if ((sec == Sec.PSK || sec == Sec.SAE) && pw.length !in 8..63) { error.setText(R.string.wifi_password_short); error.visibility = View.VISIBLE; return@setOnClickListener }
                d.dismiss()
                connect(ssid, sec, pw, hidden, authorized)
            }
            field.requestFocus()
        }
        d.show()
    }

    /** a network whose name is not broadcast, or not in the list */
    private fun askOther() {
        val name = EditText(act).apply { setHint(R.string.wifi_network_name); isSingleLine = true; textDirection = View.TEXT_DIRECTION_FIRST_STRONG }
        val field = passwordField(R.string.wifi_password_optional)
        val error = TextView(act).apply { setTextColor(bad); textSize = 13f; visibility = View.GONE }
        val d = AlertDialog.Builder(act).setTitle(R.string.wifi_other)
            .setView(box(name, field, showToggle(field), error))
            .setPositiveButton(R.string.wifi_connect, null)
            .setNegativeButton(R.string.cancel, null).create()
        d.setOnShowListener {
            d.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val ssid = name.text.toString().trim()
                val pw = field.text.toString()
                if (ssid.isEmpty()) return@setOnClickListener
                if (pw.isNotEmpty() && pw.length !in 8..63) { error.setText(R.string.wifi_password_short); error.visibility = View.VISIBLE; return@setOnClickListener }
                d.dismiss()
                val seen = results.firstOrNull { it.ssid == ssid }
                connect(ssid, seen?.sec ?: if (pw.isEmpty()) Sec.OPEN else Sec.PSK, pw.ifEmpty { null }, seen == null)
            }
            name.requestFocus()
        }
        d.show()
    }

    private fun savedId(ssid: String): Int? = Wifi.savedNetworks(app).firstOrNull { it.SSID?.removeSurrounding("\"") == ssid }?.networkId

    private fun connect(ssid: String, sec: Sec, password: String?, hidden: Boolean, authorized: Boolean = false) {
        if (busy()) return                           // APK 1.6.2: before anything is added (add() drops a saved copy of the name)
        // round 22: a saved network of that name would be replaced (also from "רשת אחרת…"): the personal code first
        if (!authorized && savedId(ssid) != null) { guardReplace(ssid) { connect(ssid, sec, password, hidden, authorized = true) }; return }
        val before = Wifi.currentSsid(app)           // before add(): it removes an old copy of the same name (perhaps this one)
        // round 22: what a failure needs to undo exactly this attempt (JoinCleanup)
        val savedBefore = Wifi.savedNetworks(app)
        val idsBefore = savedBefore.map { it.networkId }.toSet()
        val replaced = savedBefore.any { it.SSID?.removeSurrounding("\"") == ssid }
        val knownBefore = if (replaced) WifiVault.known(app, ssid) else null
        val id = try { add(ssid, sec, password, hidden) } catch (_: Exception) { -1 }
        if (id < 0) { message(act.getString(R.string.wifi_cannot_add)); return }
        switchTo(ssid, id, JoinWatch.Attempt(ssid, id, sec, password, hidden, before, addedId = id, idsBefore = idsBefore,
            replacedName = replaced, knownBefore = knownBefore))
    }

    private fun switchTo(ssid: String, id: Int, typed: JoinWatch.Attempt? = null) {
        val w = wm ?: return
        if (typed == null && busy()) return          // APK 1.6.2 (a typed attempt was checked in connect, before add)
        val a = typed ?: JoinWatch.Attempt(ssid, id, startSsid = Wifi.currentSsid(app))
        if (!JoinWatch.start(app, a)) return
        try { w.enableNetwork(id, true); w.reconnect() } catch (_: Exception) { }
        render()
    }

    /**
     * The message of a join that failed (an authentication error; JoinWatch already undid the attempt), with typing the password
     * again at once. Still saved (restored, or a saved network that was only switched to): the personal code first (guardReplace).
     */
    private fun failedMessage(a: JoinWatch.Attempt) {
        val sec = a.sec ?: results.firstOrNull { it.ssid == a.ssid }?.sec ?: Sec.PSK
        val text = act.getString(if (a.typedPassword) R.string.wifi_failed_typed else R.string.wifi_failed, a.ssid)
        val b = AlertDialog.Builder(act).setMessage(text).setPositiveButton(android.R.string.ok, null)
        if (sec == Sec.PSK || sec == Sec.SAE || sec == Sec.WEP)
            b.setNeutralButton(if (a.typedPassword) R.string.wifi_type_again else R.string.wifi_change_password) { _, _ ->
                guardReplace(a.ssid) { askPassword(a.ssid, sec, a.hidden, authorized = true) }
            }
        b.show()
    }

    private fun message(text: String) {
        AlertDialog.Builder(act).setMessage(text).setPositiveButton(android.R.string.ok, null).show()
    }

    private fun quoted(s: String?) = "\"" + (s ?: "") + "\""

    private fun add(ssid: String, sec: Sec, password: String?, hidden: Boolean): Int = addNetwork(app, ssid, sec, password, hidden)
}

private fun quoted(s: String?) = "\"" + (s ?: "") + "\""

/** A device owner may add a network on every version (an ordinary app may not since Android 10) */
@Suppress("DEPRECATION")
private fun addNetwork(ctx: Context, ssid: String, sec: Sec, password: String?, hidden: Boolean): Int {
        val w = ctx.applicationContext.getSystemService(WifiManager::class.java) ?: return -1
        val c = WifiConfiguration().apply {
            SSID = quoted(ssid)
            hiddenSSID = hidden
        }
        val api30 = Build.VERSION.SDK_INT >= 30
        when (sec) {
            Sec.OPEN -> if (api30) c.setSecurityParams(WifiConfiguration.SECURITY_TYPE_OPEN) else c.allowedKeyManagement.set(WifiConfiguration.KeyMgmt.NONE)
            Sec.OWE -> if (api30) c.setSecurityParams(WifiConfiguration.SECURITY_TYPE_OWE) else c.allowedKeyManagement.set(WifiConfiguration.KeyMgmt.NONE)
            Sec.WEP -> {
                c.allowedKeyManagement.set(WifiConfiguration.KeyMgmt.NONE)
                c.allowedAuthAlgorithms.set(WifiConfiguration.AuthAlgorithm.OPEN); c.allowedAuthAlgorithms.set(WifiConfiguration.AuthAlgorithm.SHARED)
                val key = password ?: ""
                c.wepKeys[0] = if (key.matches(Regex("^[0-9A-Fa-f]{10}$|^[0-9A-Fa-f]{26}$"))) key else quoted(key)
                c.wepTxKeyIndex = 0
            }
            Sec.PSK -> { if (api30) c.setSecurityParams(WifiConfiguration.SECURITY_TYPE_PSK) else c.allowedKeyManagement.set(WifiConfiguration.KeyMgmt.WPA_PSK); c.preSharedKey = quoted(password) }
            Sec.SAE -> {
                if (api30) c.setSecurityParams(WifiConfiguration.SECURITY_TYPE_SAE)
                else if (Build.VERSION.SDK_INT >= 29) c.allowedKeyManagement.set(WifiConfiguration.KeyMgmt.SAE)
                else c.allowedKeyManagement.set(WifiConfiguration.KeyMgmt.WPA_PSK)
                c.preSharedKey = quoted(password)
            }
            Sec.EAP -> return -1
        }
        // the same name added before (perhaps with an old password) is replaced
        Wifi.savedNetworks(ctx).firstOrNull { it.SSID?.removeSurrounding("\"") == ssid }?.networkId?.let { try { w.removeNetwork(it) } catch (_: Exception) { } }
        return w.addNetwork(c)
}

/**
 * Round 21: Wi-Fi networks shared between the managed tablets, through the server (src/shared-wifi.mjs there).
 * - A network typed into the picker that the tablet joined is queued once it reaches the internet (Android's "validated"), and
 *   goes in the next signed report (report.wifi.add). Android lets no app read the passwords of networks saved in its settings.
 * - The answer brings the shared list: a network that is not on this tablet is added (not switched to: Android joins it by itself
 *   when it is in range and the password works); a newer password replaces the one added from here; a network removed on the
 *   tablets screen goes. A network the tablet had before, or that someone typed here, is never touched by the list.
 * - The queue is kept in a file encrypted with a Keystore key until the server took it.
 */
object SharedWifi {
    private const val FILE = "wifi-share.bin"
    private const val KEY_ALIAS = "rishum-wifi-share"
    private const val FROM_SERVER = "wifiFromServer"

    internal fun joined(ctx: Context, ssid: String, sec: Sec, password: String?, hidden: Boolean) {
        if (BuildConfig.PHONE || sec == Sec.EAP) return
        val app = ctx.applicationContext
        // checked twice: Android's internet check takes a few seconds after joining
        for (delay in longArrayOf(8_000, 25_000)) Main.later(delay) {
            if (org.kvutza.rishum.Net.online && Wifi.currentSsid(app) == ssid) queue(app, JSONObject().put("ssid", ssid).put("sec", sec.name.lowercase())
                .put("password", password ?: JSONObject.NULL).put("hidden", hidden))
        }
    }

    /** what goes in the signed report: the networks to share, and the shared network the tablet is on now */
    fun reportFields(ctx: Context): JSONObject? {
        if (BuildConfig.PHONE) return null          // the phone edition shares no Wi-Fi networks
        val add = load(ctx)
        val now = Wifi.currentSsid(ctx)
        val fromServer = fromServer(ctx)
        val ok = if (now != null && fromServer.has(now)) JSONArray().put(now) else JSONArray()
        if (add.length() == 0 && ok.length() == 0) return JSONObject().put("add", JSONArray())
        return JSONObject().put("add", add).put("ok", ok)
    }

    /** the server's answer: the queue was taken, and the shared list is applied */
    @Suppress("DEPRECATION")
    fun onAnswer(ctx: Context, list: JSONArray?) {
        if (BuildConfig.PHONE || list == null) return
        val app = ctx.applicationContext
        save(app, JSONArray())
        // round 22: the shared passwords, kept encrypted for "פרטים" (kiosk/WifiVault.kt); a network removed there goes from it too
        WifiVault.fromServer(app, list)
        val w = app.getSystemService(WifiManager::class.java) ?: return
        val mine = fromServer(app)
        val saved = Wifi.savedNetworks(app).associateBy { it.SSID?.removeSurrounding("\"") }
        val listed = mutableSetOf<String>()
        for (i in 0 until list.length()) {
            val n = list.optJSONObject(i) ?: continue
            val ssid = n.optString("ssid").takeIf { it.isNotEmpty() } ?: continue
            val sec = Sec.entries.firstOrNull { it.name.lowercase() == n.optString("sec") } ?: continue
            listed += ssid
            val v = n.optLong("v")
            val ours = mine.has(ssid)
            // a network this tablet has of its own: left as it is
            if (saved.containsKey(ssid) && !ours) continue
            if (ours && mine.optLong(ssid) >= v && saved.containsKey(ssid)) continue
            val id = try { addNetwork(app, ssid, sec, if (n.isNull("password")) null else n.optString("password"), n.optBoolean("hidden")) } catch (_: Exception) { -1 }
            if (id < 0) continue
            try { w.enableNetwork(id, false) } catch (_: Exception) { }
            mine.put(ssid, v)
        }
        // removed on the tablets screen: only the ones added from here go
        for (ssid in mine.keys().asSequence().toList()) if (ssid !in listed) {
            saved[ssid]?.networkId?.let { try { w.removeNetwork(it) } catch (_: Exception) { } }
            mine.remove(ssid)
        }
        Prefs.of(app).edit().putString(FROM_SERVER, mine.toString()).apply()
    }

    /**
     * APK 1.6.2: the device was revoked (Revoked.kt): the queue of passwords to share goes (it can never be sent now). The networks
     * themselves stay in Android's settings, so a revoked tablet keeps its connection.
     */
    @Synchronized fun clear(ctx: Context) { save(ctx, JSONArray()) }

    private fun fromServer(ctx: Context) = try { JSONObject(Prefs.of(ctx).getString(FROM_SERVER, null) ?: "{}") } catch (_: Exception) { JSONObject() }

    @Synchronized private fun queue(ctx: Context, n: JSONObject) {
        val list = load(ctx)
        val keep = JSONArray()
        for (i in 0 until list.length()) list.optJSONObject(i)?.takeIf { it.optString("ssid") != n.optString("ssid") }?.let { keep.put(it) }
        keep.put(n)
        save(ctx, keep)
    }

    // ===== the queue on disk: AES-GCM with a Keystore key (as signin/Logins.kt) =====
    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build())
        return gen.generateKey()
    }

    @Synchronized private fun load(ctx: Context): JSONArray {
        val f = File(ctx.filesDir, FILE)
        if (!f.exists()) return JSONArray()
        return try {
            val raw = f.readBytes()
            val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw.copyOfRange(0, 12))) }
            JSONArray(String(c.doFinal(raw.copyOfRange(12, raw.size)), Charsets.UTF_8))
        } catch (_: Exception) { JSONArray() }
    }

    @Synchronized private fun save(ctx: Context, list: JSONArray) {
        val f = File(ctx.filesDir, FILE)
        if (list.length() == 0) { f.delete(); return }
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        val body = c.doFinal(list.toString().toByteArray(Charsets.UTF_8))
        val tmp = File(ctx.filesDir, "$FILE.tmp")
        tmp.writeBytes(c.iv + body)
        tmp.renameTo(f)
    }
}

/** A ScrollView no taller than maxPx (the Wi-Fi list on a small phone) */
/** APK 1.6.2: the picker's list knows whether a finger is on it, so it is not rebuilt under the finger (a tap would be lost) */
private class TouchList(ctx: Context) : LinearLayout(ctx) {
    var touching = false
        private set
    var onRelease: (() -> Unit)? = null
    override fun dispatchTouchEvent(ev: android.view.MotionEvent): Boolean {
        if (ev.actionMasked == android.view.MotionEvent.ACTION_DOWN) touching = true
        val handled = super.dispatchTouchEvent(ev)
        // after the lift: the click the lift posted runs first, then a rebuild that waited
        if (ev.actionMasked == android.view.MotionEvent.ACTION_UP || ev.actionMasked == android.view.MotionEvent.ACTION_CANCEL) { touching = false; post { onRelease?.invoke() } }
        return handled
    }
}

private class CappedScroll(ctx: Context, private val maxPx: () -> Int) : ScrollView(ctx) {
    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        super.onMeasure(widthMeasureSpec, View.MeasureSpec.makeMeasureSpec(maxPx(), View.MeasureSpec.AT_MOST))
    }
}
