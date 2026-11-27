package org.kvutza.rishum.signin

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.webkit.CookieManager
import org.json.JSONArray
import org.json.JSONObject
import org.kvutza.rishum.BuildConfig
import org.kvutza.rishum.Config
import org.kvutza.rishum.Main
import org.kvutza.rishum.MainActivity
import org.kvutza.rishum.Net
import org.kvutza.rishum.Prefs
import org.kvutza.rishum.R
import org.kvutza.rishum.WebHost
import org.kvutza.rishum.kiosk.Kiosk
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * The registrars of a managed tablet (round 11). The tablet's own "who is registering now?" screen (Gate.kt) is the only
 * lock (as device owner the app turns Samsung's lock screen off), so Samsung's forced PIN never appears.
 *
 * How it works:
 *  - Every registrar has a short registrar code, set on the site (his account, or the admin's users screen).
 *  - The page signs a request with the tablet's key (it never leaves the page); the app sends it (provision) and gets every
 *    registrar who has a code: his name, the hash of his code, and for a registrar new to this tablet, a session of his own,
 *    bound to this tablet and kept until it is revoked. The session keys never pass through the page.
 *  - The app fetches each registrar's details (/api/me) and student list with his own session while online, so he can
 *    start offline too.
 *  - He picks his name and types his code (checked here, also offline); his session goes into the WebView and the page
 *    switches to him. Every mark is signed with his own session, from this tablet.
 *  - Every report (kiosk/Heartbeat.kt) says which registrars are still valid; the others leave the tablet. A code deleted,
 *    a user disabled, "sign out of all devices": the tablet hears it the next time it is online.
 */
object Signin {
    private val io = Executors.newSingleThreadExecutor()
    private const val MAX_FAILS = 5
    private const val BLOCK_MS = 10 * 60_000L
    private const val REFETCH_MS = 30 * 60_000L

    @Volatile private var activation: String? = null        // /api/me of the registrar who just signed in, for the page ("" = ask the server)
    @Volatile private var choosingOther = false             // "staff sign-in": the site's sign-in page is showing on purpose

    /**
     * A managed tablet (device owner) keeps registrars; so does the phone edition (docs/decisions.md, "אפליקציית Play").
     * The phone gets the list only when the server trusts it (Play Integrity, or marked "trusted device" by hand); without a
     * list nothing here changes anything on a phone: no code screen, nobody is signed out (see lockDown).
     */
    fun enabled(ctx: Context) = BuildConfig.PHONE || Kiosk.isOwner(ctx)

    /** the phone edition with no list (not trusted, or not yet): an ordinary app, the site's own sign-in only */
    private fun phoneWithoutList(ctx: Context) = BuildConfig.PHONE && Logins.all(ctx).isEmpty()

    fun currentId(ctx: Context): String? = Prefs.of(ctx).getString("signinCurrent", null)
    private fun setCurrent(ctx: Context, id: String?) { Prefs.of(ctx).edit().apply { if (id == null) remove("signinCurrent") else putString("signinCurrent", id) }.apply() }
    fun current(ctx: Context): SavedLogin? = Logins.byId(ctx, currentId(ctx))

    // ===== from the page =====

    /** a request signed by the page with the tablet's key: { deviceId, ts, signature }. The app sends it and keeps the answer. */
    fun provision(ctx: Context, json: String) {
        val app = ctx.applicationContext
        if (!enabled(app) || !Net.online) return
        val req = try { JSONObject(json) } catch (_: Exception) { return }
        if (req.optString("deviceId") != Prefs.of(app).getString("deviceId", null)) return
        io.execute {
            req.put("have", JSONArray(Logins.ids(app)))
            val (status, answer) = request(app, "POST", "/api/tablet/provision", req, null)
            if (status == 200 && answer != null) apply(app, answer)
        }
    }

    /**
     * /api/me from the page (online): the fresh details of a registrar of this tablet, signed in now. Someone else (signed in
     * through the site: a one-time code, a passkey) is in now too, so "כניסה עם קוד חד־פעמי" is over (24.11): when he is signed
     * out later (the idle time, "יציאה", a session that ended) the code screen comes back, not the site's sign-in page.
     */
    fun onAccount(ctx: Context, json: String) {
        val app = ctx.applicationContext
        val me = try { JSONObject(json) } catch (_: Exception) { return }
        val saved = Logins.bySession(app, me.optString("sessionId"))
        if (saved != null) {
            Logins.update(app, saved.id) { it.me = json; it.name = me.optString("name", it.name) }
            setCurrent(app, saved.id)
        } else {
            if (currentId(app) != null) setCurrent(app, null)
            bindSoon(app)
        }
        choosingOther = false
    }

    // ===== the phone (1.7.0, the user's decision 24.11): every session of the app goes by the phone's idle setting =====

    @Volatile private var bindAsked: String? = null

    /**
     * sha256 (hex) of the site's session cookie in the WebView: the server keeps exactly that (sessions.key_hash), and nobody but a
     * holder of the cookie can know it. The phone sends it inside its signed report (kiosk/Heartbeat.kt), and the server binds that
     * session to this phone (src/tablet-signin.mjs, bindPhoneSession): it then goes by "חזרה למסך הקוד בטלפון" (phone_idle), not by
     * the site's idle hour. Never trusted from the device id a sign-in sends (not signed). null: a tablet, or no session.
     */
    fun sessionHash(ctx: Context): String? {
        if (!BuildConfig.PHONE) return null
        return currentCookie(ctx.applicationContext)?.second?.takeIf { it.isNotEmpty() }?.let { AppStart.keyHash(it) }
    }

    /** someone just signed in through the site: report now, so the session is bound at once (once per session in a process) */
    private fun bindSoon(app: Context) {
        val hash = sessionHash(app) ?: return
        if (hash == Prefs.of(app).getString(BOUND_SESSION, null) || hash == bindAsked) return
        bindAsked = hash
        Main.post { org.kvutza.rishum.kiosk.Heartbeat.report(app) }
    }

    /** the server bound the session: the page asks for its details again, and takes the phone's idle time (public/app.mjs, refreshMe) */
    fun onSessionBound(ctx: Context, hash: String) {
        val app = ctx.applicationContext
        if (Prefs.of(app).getString(BOUND_SESSION, null) == hash) return
        Prefs.of(app).edit().putString(BOUND_SESSION, hash).apply()
        Main.post { if (WebHost.ownPage.get()) WebHost.js("window.rishumApp&&window.rishumApp.refreshMe&&window.rishumApp.refreshMe()") }
    }

    /**
     * for the page's "sign out": a registrar of this tablet goes back to the gate instead. signedIn (1.7.0): is anyone in, as this
     * app sees it, wherever the app keeps the code screen (AppStart.reportsSignedIn). false after lockDown: the page does not show
     * its saved user when it loads (public/app.mjs, appSaysNobodyIn), also when lockDown came while the page was still loading
     * and the app reloaded it instead of the page's showLogin (which deletes the saved user).
     */
    fun stateJson(ctx: Context): String {
        val app = ctx.applicationContext
        return JSONObject().put("enabled", enabled(app)).put("saved", current(app) != null).put("count", Logins.all(app).size)
            .apply { if (AppStart.reportsSignedIn(enabled(app), BuildConfig.PHONE, Logins.all(app).size)) put("signedIn", anyoneIn(app)) }.toString()
    }

    /** an account of the list, or someone the page said is signed in through the site (Bridge.setUser) */
    private fun anyoneIn(app: Context) = current(app) != null || Prefs.of(app).getString("user", null).let { it != null && it != "null" }

    /** "sign out" of a registrar: back to the gate; he stays on the tablet and signed in */
    fun lock(ctx: Context) = lockDown(ctx)

    /**
     * The tablet's registration on the site changed (revoked, registered again) or a test pointed the app at another server:
     * the registrars' sessions were bound to the old one and cannot work any more. They are dropped; the next list brings new ones.
     */
    fun forgetAll(ctx: Context) {
        val app = ctx.applicationContext
        current(app)?.let { clearCookie(app, it.cookieName) }
        Logins.clear(app)
        setCurrent(app, null)
        Prefs.of(app).edit().remove("registrarsKey").remove("nativeKeyBound").apply()     // the report key is bound again for the new registration
        Main.post { WebHost.currentActivity()?.hideGate() }
    }

    /**
     * APK 1.6.2: the device was revoked (Revoked.kt): every account with a code and its session leave it, and nobody is in.
     * The cookies go with the page's data (WebHost.wipe); the report key stays (a new registration binds it again).
     */
    fun wipe(ctx: Context) {
        val app = ctx.applicationContext
        Logins.clear(app)
        setCurrent(app, null)
        choosingOther = false
        activation = null
        Prefs.of(app).edit().remove("registrarsKey").remove("nativeKeyBound").remove("user").remove(LAST_TOUCH).remove(PHONE_IDLE).remove(BOUND_SESSION).apply()
        Main.post { WebHost.currentActivity()?.hideGate() }
    }

    /** the page signed out (a session that ended, "יציאה"): the gate, if the tablet has registrars (AppStart.gateOnSignOut) */
    fun onSignedOut(ctx: Context) {
        val app = ctx.applicationContext
        org.kvutza.rishum.Downloads.dropPrivate(app)        // APK 1.7.0: a locked tablet's PDF copies to print go with whoever signed out
        setCurrent(app, null)
        if (AppStart.gateOnSignOut(enabled(app), Logins.all(app).size, choosingOther)) Main.post { WebHost.currentActivity()?.showGate() }
    }

    // ===== the list from the server =====

    private fun apply(app: Context, answer: JSONObject) {
        val accounts = answer.optJSONArray("accounts") ?: return
        val cookieName = answer.optString("cookieName").takeIf { it.isNotEmpty() } ?: if (Config.baseUrl(app).startsWith("https://")) "__Host-rishum" else "rishum"
        val keep = mutableSetOf<String>()
        for (i in 0 until accounts.length()) {
            val a = accounts.optJSONObject(i) ?: continue
            val id = a.optString("loginId")
            val key = a.optString("sessionKey").takeIf { it.isNotEmpty() }
            val existing = Logins.byId(app, id)
            when {
                existing != null -> {
                    Logins.update(app, id) { l ->
                        l.name = a.optString("name", l.name)
                        if (l.codeAt != a.optString("codeAt")) { l.fails = 0; l.blockedUntil = 0 }       // a new code: a fresh start
                        l.code = a.optJSONObject("code"); l.codeAt = a.optString("codeAt"); l.idleMinutes = a.optInt("idleMinutes")
                    }
                    keep += id
                }
                key != null -> {
                    Logins.put(app, SavedLogin(id = id, userId = a.optString("userId"), name = a.optString("name"), sessionId = a.optString("sessionId"),
                        cookieName = cookieName, cookie = key, me = null, code = a.optJSONObject("code"), codeAt = a.optString("codeAt"),
                        idleMinutes = a.optInt("idleMinutes")))
                    keep += id
                }
            }
        }
        // the server closed these (or no longer lists them): they leave the tablet
        val removed = (0 until (answer.optJSONArray("removed")?.length() ?: 0)).map { answer.getJSONArray("removed").getString(it) }.toSet()
        var currentGone = false
        for (l in Logins.all(app)) if (l.id !in keep || l.id in removed) {
            if (currentId(app) == l.id) currentGone = true
            Logins.remove(app, l.id)
            dropRoster(l.userId)
        }
        answer.optString("registrars").takeIf { it.isNotEmpty() }?.let { Prefs.of(app).edit().putString("registrarsKey", it).apply() }
        if (answer.has("phoneIdleMinutes")) setPhoneIdle(app, answer.optInt("phoneIdleMinutes", -1))     // a phone (24.11)
        afterChange(app, currentGone)
        prefetch(app)
    }

    /** the phone's "חזרה למסך הקוד בטלפון" for the device itself, from the list or a report (0..1440; anything else is ignored) */
    private fun setPhoneIdle(app: Context, minutes: Int) {
        if (BuildConfig.PHONE && minutes in 0..1440) Prefs.of(app).edit().putInt(PHONE_IDLE, minutes).apply()
    }

    /** each registrar's details and student list, with his own session, so he can start offline (at most every half hour) */
    private fun prefetch(app: Context) {
        val deviceId = Prefs.of(app).getString("deviceId", null) ?: return
        val now = System.currentTimeMillis()
        for (l in Logins.all(app)) {
            if (!Net.online) return
            if (l.me != null && now - l.fetchedAt < REFETCH_MS) continue
            val cookie = l.cookieName to l.cookie
            val (s1, me) = requestText(app, "GET", "/api/me?device=$deviceId", null, cookie)
            if (s1 == 401) continue                     // ended: the next report removes him
            if (s1 != 200 || me == null) continue
            Logins.update(app, l.id) { it.me = me; it.fetchedAt = now; try { it.name = JSONObject(me).optString("name", it.name) } catch (_: Exception) { } }
            val (s2, roster) = requestText(app, "GET", "/api/roster", null, cookie)
            if (s2 == 200 && roster != null && roster.startsWith("{")) Main.post {
                if (WebHost.ownPage.get()) WebHost.js("window.rishumApp&&window.rishumApp.storeRoster&&window.rishumApp.storeRoster(${JSONObject.quote(l.userId)},$roster)")
            }
        }
    }

    // ===== signing in (Gate.kt) =====

    /** the registrar is in: his session back in the WebView, and the page switches to him (also offline) */
    fun activate(act: MainActivity, login: SavedLogin) {
        val app = act.applicationContext
        setCookie(app, login.cookieName, login.cookie)
        setCurrent(app, login.id)
        choosingOther = false
        Logins.update(app, login.id) { it.fails = 0; it.blockedUntil = 0; it.lastUnlockAt = System.currentTimeMillis() }
        Main.lastTouch = System.currentTimeMillis()
        val me = login.me ?: "null"                 // no copy yet (just added): the page asks the server with his session
        if (WebHost.ownPage.get()) WebHost.js("window.rishumApp&&window.rishumApp.useAccount?window.rishumApp.useAccount($me):location.replace('/register')")
        else { activation = me; WebHost.open(act, "/register") }
    }

    /** a page finished loading: a registrar who signed in while it was not loaded is handed to it now */
    fun afterPageLoad() {
        val me = activation ?: return
        activation = null
        WebHost.js("window.rishumApp&&window.rishumApp.useAccount&&window.rishumApp.useAccount($me)")
    }

    /**
     * A wrong code. Every 5 wrong codes block him on this tablet, each block four times longer than the last: 10 minutes, 40,
     * 2h40, then a day and more. The count stays across new lists from the server and across restarts (it is in the encrypted
     * file); only his right code, or a new code, resets it. (Round 12: before, a new list gave one more guess every time.)
     */
    fun failed(ctx: Context, login: SavedLogin): String {
        val app = ctx.applicationContext
        Logins.update(app, login.id) {
            it.fails += 1
            if (it.fails % MAX_FAILS == 0) {
                val step = (it.fails / MAX_FAILS - 1).coerceAtMost(6)
                it.blockedUntil = System.currentTimeMillis() + BLOCK_MS * (1L shl (2 * step))
            }
        }
        val l = Logins.byId(app, login.id)
        return if ((l?.blockedUntil ?: 0) > System.currentTimeMillis()) app.getString(R.string.signin_blocked) else app.getString(R.string.signin_wrong)
    }

    /** staff (or a registrar without a code yet): the site's own sign-in page, with a password or a one-time code (online) */
    fun newSignIn(act: MainActivity) {
        val app = act.applicationContext
        current(app)?.let { clearCookie(app, it.cookieName) } ?: currentCookie(app)?.let { clearCookie(app, it.first) }
        setCurrent(app, null)
        choosingOther = true
        // the page goes to its sign-in without "signing out" (which would wipe the registrars' offline lists)
        if (WebHost.ownPage.get()) WebHost.js("window.rishumApp&&window.rishumApp.showLogin?window.rishumApp.showLogin():location.replace('/')")
        else WebHost.reload(app)
    }

    /**
     * idle for longer than the policy allows: back to the gate (MainActivity checks every half minute, the phone also on its way
     * back: idleOnResume). An account of the list: by its own idleMinutes. The phone (24.11, the manager's decision): someone
     * signed in through the site (a one-time code, a passkey) on a phone that holds the list, by the phone's setting
     * (AppStart.siteIdleMinutes); lockDown then signs him out and shows the code screen. The server and the page go by the same
     * setting for his session once it is bound to this phone (sessionHash); until then (seconds after the sign-in, or an unbound
     * session) by the site's hour, whose sign-out reaches onSignedOut and the code screen too. A tablet: only the accounts.
     */
    fun idleExpired(ctx: Context): Boolean {
        val now = System.currentTimeMillis()
        current(ctx)?.let { return AppStart.idleExpired(now, Main.lastTouch, it.lastUnlockAt, it.idleMinutes) }
        val minutes = idleMinutesNow(ctx) ?: return false
        return AppStart.idleExpired(now, Main.lastTouch, 0L, minutes)
    }

    /** the idle time of whoever is in (an account of the list: its own; else the site user's, as above); null: none applies */
    fun idleMinutesNow(ctx: Context): Int? = current(ctx)?.idleMinutes
        ?: AppStart.siteIdleMinutes(BuildConfig.PHONE, siteUserIn(ctx), Logins.all(ctx).map { it.idleMinutes }, Prefs.of(ctx).getInt(PHONE_IDLE, -1))

    /** someone is signed in on the site's page who is not an account of the list (the page said so: Bridge.setUser) */
    private fun siteUserIn(ctx: Context) = current(ctx) == null && Prefs.of(ctx).getString("user", null).let { it != null && it != "null" }

    /**
     * Round 22 (APK 1.6.1): the phone checks the idle time the moment the app comes back (onResume runs before any touch counts).
     * Before, the check came 30 seconds after onResume, and a touch in the meantime moved the last touch: someone back after the
     * idle time who touched at once got past the code screen. A tablet: no change (its check every half minute, and the screen
     * going off locks it). true when it locked.
     */
    fun idleOnResume(ctx: Context): Boolean {
        if (!AppStart.checkIdleOnResume(BuildConfig.PHONE) || !idleExpired(ctx)) return false
        lockDown(ctx)
        return true
    }

    /** nobody is signed in on the site (its sign-in page shows) and the tablet has registrars */
    fun nobodyIn(ctx: Context): Boolean = enabled(ctx) && Logins.all(ctx).isNotEmpty() && Prefs.of(ctx).getString("user", null).let { it == null || it == "null" }

    /**
     * Round 22 (APK 1.6.1, the tablets test): a new screen of the app in the same process. After an install (and likely a silent
     * update) Android opens the home screen (HomeAlias) again a second or so after the start: a new MainActivity takes the page
     * and closes the first one, whose code screen went with it, and onAppStart had already run. The site's sign-in page showed.
     * Now every new screen (and a new intent) shows the code screen when nobody is in and the device has accounts with a code,
     * as at the first start; not when "כניסה עם קוד חד־פעמי" opened the site's page on purpose. Nobody is signed out here (the
     * start did that on a tablet; the phone signs nobody out). Both editions.
     */
    fun gateOnNewScreen(ctx: Context): Boolean {
        val app = ctx.applicationContext
        return AppStart.gateOnNewScreen(enabled(app), Logins.all(app).size, anyoneIn(app), choosingOther)
    }

    /**
     * Lock the tablet now (round 12: a real lock, not a screen on top). A registrar of this tablet: his cookie leaves the WebView
     * (he stays on the tablet, his session stays valid for his next sign-in with his code). Anyone signed in through the site
     * (a password, a one-time code, the registrar code): signed out, his cookie leaves the WebView now and his session ends on the
     * server as soon as there is a connection. Either way the page forgets who was in and goes to its sign-in, and the gate
     * shows when the tablet has registrars. Marks waiting to be sent stay and are still sent (they carry their own signatures).
     * Used for "sign out", the screen going off, the idle time, and every start of the app on a tablet (a restart must not open
     * as anyone there; the phone edition keeps whoever was in: onAppStart).
     * 1.7.0: a page still loading (not ownPage, after the process ended) is reloaded, not told showLogin, so its saved user is
     * not deleted here: the page deletes it as it loads, since signinState() now says signedIn: false (stateJson).
     */
    fun lockDown(ctx: Context) {
        val app = ctx.applicationContext
        org.kvutza.rishum.kiosk.Wifi.closeSecrets()        // round 22: a Wi-Fi password shown from "פרטים" does not stay up
        org.kvutza.rishum.Downloads.dropPrivate(app)       // APK 1.7.0: and a locked tablet's PDF copies to print do not either,
        org.kvutza.rishum.kiosk.PrintGuard.onLockDown(app) // nor a print dialog with the last one's document (it closes)
        if (!enabled(app) || phoneWithoutList(app)) return
        choosingOther = false
        val tablet = current(app)
        val siteUser = tablet == null && Prefs.of(app).getString("user", null).let { it != null && it != "null" }
        val cookie = currentCookie(app)
        if (tablet != null) clearCookie(app, tablet.cookieName)
        cookie?.let { clearCookie(app, it.first) }
        setCurrent(app, null)
        Prefs.of(app).edit().remove("user").apply()
        if (siteUser && cookie != null) io.execute { request(app, "POST", "/api/logout", JSONObject(), cookie) }
        if (tablet != null || siteUser) Main.post {
            if (WebHost.ownPage.get()) WebHost.js("window.rishumApp&&window.rishumApp.showLogin?window.rishumApp.showLogin():location.replace('/')") else WebHost.reload(app)
        }
        if (Logins.all(app).isNotEmpty()) Main.post { WebHost.currentActivity()?.showGate() }
    }

    /**
     * the screen went off on a managed tablet (the power button, or the screen timeout). Not on a phone: it has a lock screen
     * of its own, and goes off many times a day; there only the idle time (checked also the moment the app comes back) and
     * "sign out" return to the code screen. A new start of the app signs out on a tablet only (onAppStart).
     */
    fun onScreenOff(ctx: Context) { if (!BuildConfig.PHONE) lockDown(ctx) }

    @Volatile private var started = false
    private const val LAST_TOUCH = "lastTouch"
    private const val PHONE_IDLE = "phoneIdleMinutes"      // the phone (24.11): its setting for the device, from the server
    private const val BOUND_SESSION = "boundSession"       // the phone (24.11): the hash of the last session the server bound to it

    /**
     * The app's process just started (a restart, a crash, an update).
     * - A tablet (shared): nobody stays signed in from before (lockDown), as always.
     * - The phone edition (round 22, APK 1.6.1, the user's decision): a personal device, and Android ends a background app's
     *   process often. Whoever was in stays in: no /api/logout and no cookie cleared (before, someone with only a one-time code
     *   needed a new one again and again). The code screen comes back only after the idle time (measured from the last touch,
     *   kept across the restart: onLeave) and on "יציאה", as before.
     */
    fun onAppStart(ctx: Context) {
        if (started) return
        started = true
        if (AppStart.signsOut(BuildConfig.PHONE)) { lockDown(ctx); return }
        Main.lastTouch = AppStart.lastTouch(BuildConfig.PHONE, Main.lastTouch, Prefs.of(ctx).getLong(LAST_TOUCH, 0))
    }

    /** the app left the screen: the phone keeps the last touch, so the idle time still counts from it after a restart */
    fun onLeave(ctx: Context) {
        if (BuildConfig.PHONE) Prefs.of(ctx).edit().putLong(LAST_TOUCH, Main.lastTouch).apply()
    }

    // ===== the server's answer to the tablet's report =====

    /** phoneIdle (the phone, 24.11): the report's phoneIdleMinutes, the phone's setting for whoever is in through the site; -1: none */
    fun onStates(ctx: Context, states: JSONArray, registrars: String?, phoneIdle: Int = -1) {
        val app = ctx.applicationContext
        if (phoneIdle >= 0) setPhoneIdle(app, phoneIdle)
        var currentGone = false
        var refresh = false
        for (i in 0 until states.length()) {
            val s = states.optJSONObject(i) ?: continue
            val id = s.optString("id")
            when (s.optString("state")) {
                "ok" -> Logins.update(app, id) { l ->
                    l.name = s.optString("name", l.name)
                    l.idleMinutes = s.optInt("idleMinutes", l.idleMinutes)
                    if (s.optString("codeAt") != (l.codeAt ?: "")) refresh = true     // a new code: its hash comes with the list
                }
                // signed out everywhere, code deleted, user disabled, tablet revoked, expired, or unknown to the server
                else -> {
                    val l = Logins.byId(app, id) ?: continue
                    if (currentId(app) == id) currentGone = true
                    Logins.remove(app, id)
                    dropRoster(l.userId)
                    refresh = true
                }
            }
        }
        // someone got a code, lost one, or changed role since the last list
        if (!registrars.isNullOrEmpty() && registrars != Prefs.of(app).getString("registrarsKey", null)) refresh = true
        afterChange(app, currentGone)
        if (refresh) askForList()
    }

    /** a registrar who left the tablet: his saved student list in the page goes too */
    private fun dropRoster(userId: String) = Main.post {
        if (WebHost.ownPage.get()) WebHost.js("window.rishumApp&&window.rishumApp.dropRoster&&window.rishumApp.dropRoster(${JSONObject.quote(userId)})")
    }

    /** the page signs a new request for the list (it holds the tablet's key) */
    fun askForList() = Main.post { if (WebHost.ownPage.get()) WebHost.js("window.rishumApp&&window.rishumApp.provision&&window.rishumApp.provision()") }

    /**
     * The phone edition: the phone was revoked, or is no longer trusted (kiosk/Heartbeat.kt): the whole list leaves it now.
     * Whoever was signed in through the site stays; a registrar from the list is signed out. The report key stays bound.
     */
    fun dropList(ctx: Context) {
        val app = ctx.applicationContext
        val all = Logins.all(app)
        if (all.isEmpty()) return
        val currentGone = current(app) != null
        for (l in all) { Logins.remove(app, l.id); dropRoster(l.userId) }
        Prefs.of(app).edit().remove("registrarsKey").apply()
        afterChange(app, currentGone)
    }

    private fun afterChange(app: Context, currentGone: Boolean) {
        // the phone edition without a list any more: no code screen
        if (phoneWithoutList(app)) Main.post { WebHost.currentActivity()?.hideGate() }
        if (currentGone) {
            currentCookie(app)?.let { clearCookie(app, it.first) }
            setCurrent(app, null)
            Main.post { WebHost.reload(app); if (Logins.all(app).isNotEmpty()) WebHost.currentActivity()?.showGate() }
        } else Main.post { WebHost.currentActivity()?.refreshGate() }       // names on the open screen may have changed
    }

    fun message(act: Activity, text: String) { AlertDialog.Builder(act).setMessage(text).setPositiveButton(android.R.string.ok, null).show() }

    // ===== the session cookie and the server =====

    private fun names() = listOf("__Host-rishum", "rishum")

    fun currentCookie(app: Context): Pair<String, String>? {
        val raw = CookieManager.getInstance().getCookie(Config.baseUrl(app)) ?: return null
        for (part in raw.split(';').map { it.trim() }) for (n in names()) if (part.startsWith("$n=")) return n to part.substring(n.length + 1)
        return null
    }

    fun setCookie(app: Context, name: String, value: String, maxAge: Long = 315_360_000) {
        val base = Config.baseUrl(app)
        val secure = base.startsWith("https://")
        CookieManager.getInstance().setCookie(base, "$name=$value; Path=/; Max-Age=$maxAge; HttpOnly; SameSite=Strict${if (secure) "; Secure" else ""}")
        CookieManager.getInstance().flush()
    }

    fun clearCookie(app: Context, name: String) = setCookie(app, name, "", 0)

    /**
     * The app's own request to the site, with a given session or none. Cookies in the answer are ignored on purpose: an
     * answer for one registrar must never touch the session of whoever is signed in in the WebView.
     */
    fun requestText(app: Context, method: String, path: String, body: JSONObject?, cookie: Pair<String, String>?): Pair<Int, String?> = try {
        val base = Config.baseUrl(app)
        val c = URL(base + path).openConnection() as HttpURLConnection
        c.requestMethod = method
        c.connectTimeout = 10_000; c.readTimeout = 20_000
        c.instanceFollowRedirects = false
        c.setRequestProperty("Origin", base)
        cookie?.let { c.setRequestProperty("Cookie", "${it.first}=${it.second}") }
        if (body != null) {
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json")
            c.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
        }
        val status = c.responseCode
        val text = (if (status < 400) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() }
        c.disconnect()
        status to text
    } catch (_: Exception) { 0 to null }

    fun request(app: Context, method: String, path: String, body: JSONObject?, cookie: Pair<String, String>?): Pair<Int, JSONObject?> {
        val (status, text) = requestText(app, method, path, body, cookie)
        return status to text?.let { try { JSONObject(it) } catch (_: Exception) { null } }
    }
}

/** Round 22 (APK 1.6.1): what a new start of the app's process does to whoever was signed in, by edition. Pure (JVM tests). */
internal object AppStart {
    /** a tablet is shared: a restart signs out; a phone is personal: it does not */
    fun signsOut(phone: Boolean) = !phone

    /** the last touch the idle time counts from after a restart: the phone's saved one (a tablet signs out anyway) */
    fun lastTouch(phone: Boolean, inMemory: Long, saved: Long) = if (phone) maxOf(inMemory, saved) else inMemory

    /** the phone checks the idle time as the app comes back, before a touch counts; a tablet keeps its half-minute check only */
    fun checkIdleOnResume(phone: Boolean) = phone

    /** a new screen of the app: the code screen when there are accounts with a code, nobody is in, and the site's page is not wanted */
    fun gateOnNewScreen(enabled: Boolean, accounts: Int, signedIn: Boolean, choosingOther: Boolean) =
        enabled && accounts > 0 && !signedIn && !choosingOther

    /**
     * the page signed out: the code screen when there are accounts with a code, unless "כניסה עם קוד חד־פעמי" still wants the
     * site's sign-in page (choosingOther: set by newSignIn, until someone is in). 24.11: whoever signs in through the site ends it
     * too (Signin.onAccount), so someone in with a one-time code who is signed out later gets the code screen, not the site's page.
     */
    fun gateOnSignOut(enabled: Boolean, accounts: Int, choosingOther: Boolean) = enabled && accounts > 0 && !choosingOther

    /**
     * 1.7.0: does signinState() say whether anyone is in (signedIn): wherever lockDown works, so the page may trust a false there
     * and drop its saved user (public/app.mjs, appSaysNobodyIn). Not a phone without a list (an ordinary app, nobody is signed out
     * there), and not the tablet edition on a tablet that is not managed.
     */
    fun reportsSignedIn(enabled: Boolean, phone: Boolean, accounts: Int) = enabled && !(phone && accounts == 0)

    /** longer than the policy allows since the last touch (or the last sign-in with the code, if later); 0 minutes: never */
    fun idleExpired(now: Long, lastTouch: Long, lastUnlockAt: Long, idleMinutes: Int) =
        idleMinutes > 0 && now - maxOf(lastTouch, lastUnlockAt) > idleMinutes * 60_000L

    /**
     * The phone (24.11, the manager's decision): the idle minutes for someone signed in through the site (not an account of the
     * list) on a phone that holds the list: the phone's setting for the device (setting, from the server; -1 before an answer
     * carried it), or else the accounts' own (the server gives every account on a phone that same setting). null: nothing to check
     * (a tablet, a phone without a list: an ordinary app, or nobody in through the site).
     */
    fun siteIdleMinutes(phone: Boolean, siteUserIn: Boolean, accounts: List<Int>, setting: Int): Int? = when {
        !phone || !siteUserIn || accounts.isEmpty() -> null
        setting >= 0 -> setting
        else -> accounts.maxOrNull() ?: 0
    }

    /** sha256 of a session cookie's value, lowercase hex: what the server keeps as sessions.key_hash (src/security.mjs, sha256) */
    fun keyHash(cookieValue: String): String =
        java.security.MessageDigest.getInstance("SHA-256").digest(cookieValue.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
}
