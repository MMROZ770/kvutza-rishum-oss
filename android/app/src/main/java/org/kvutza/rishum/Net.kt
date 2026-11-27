package org.kvutza.rishum

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import java.net.URL
import java.net.URLConnection

/**
 * Sees the connection drop and return at once, also with the screen off (a website only learns it while it is open).
 * "Online" means a network that offers internet. Android's own check that the internet really answers ("validated") is not
 * required, because a filtered network may block Google's check address; the site's own send decides in the end.
 * When the network returns, or becomes validated, the page is asked to send right away, and again a few times after that.
 *
 * APK 1.7.0 (the S24 test, Android 15): an app in the background has a network only while a job of it runs, and `online` may
 * be an old value of the process then (it said "offline" while Android had just opened the network to the phone's report job).
 * So while the job runs, the network Android gave it (JobParameters.getNetwork) counts: `usable` is true, the app's own requests
 * go through it (`open`), and the process is bound to it (bindProcessToNetwork) so the page's requests go there too. The job's
 * network and the binding end with the job, and at once when the default network moves to another one or is lost (defaultIs).
 * Nothing of this runs on a tablet
 * (only HeartbeatJob, in the phone edition, calls jobStarted).
 */
object Net {
    @Volatile var online: Boolean = true
        private set
    private var validated = false
    private var started = false

    /** the network a running job of the app holds (the phone's HeartbeatJob), or null */
    @Volatile var jobNetwork: Network? = null
        private set
    private var boundByJob: Network? = null      // main thread: the process is bound to it for the job

    /** may the app try to reach the server now: online as it sees it, or a running job holds a network from Android */
    val usable: Boolean get() = NetRule.usable(online, jobNetwork != null)

    /** a connection to the server: through the job's network while a job holds one, otherwise the default network (as before) */
    fun open(url: URL): URLConnection {
        val n = jobNetwork ?: return url.openConnection()
        return try { n.openConnection(url) } catch (_: Exception) { url.openConnection() }
    }

    fun start(ctx: Context) {
        if (started) return
        started = true
        val app = ctx.applicationContext
        val cm = app.getSystemService(ConnectivityManager::class.java)
        val caps = cm.activeNetwork?.let { cm.getNetworkCapabilities(it) }
        online = caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
        validated = caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
        cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: Network, nc: NetworkCapabilities) {
                val nowValidated = nc.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
                val becameValidated = nowValidated && !validated
                validated = nowValidated
                Main.post { defaultIs(app, network) }
                changed(app, nc.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET), becameValidated)
            }
            override fun onLost(network: Network) {
                validated = false
                Main.post { defaultIs(app, null) }
                changed(app, false, false)
            }
        })
    }

    /**
     * APK 1.7.0, main thread: the default network is now `now` (null: none at all). A job's network that is not the default any more
     * goes, and so does the binding to it: the requests go out on the default network then (Net.open), and `usable` follows `online`
     * (set from the new default right after). Before, the job's network stayed, and the requests kept going to a network that was gone.
     */
    private fun defaultIs(app: Context, now: Network?) {
        if (NetRule.unbind(jobNetwork, now)) jobNetwork = null
        if (NetRule.unbind(boundByJob, now)) unbind(app)
    }

    private fun changed(app: Context, nowOnline: Boolean, becameValidated: Boolean) = Main.post { update(app, nowOnline, becameValidated) }

    /** main thread */
    private fun update(app: Context, nowOnline: Boolean, becameValidated: Boolean) {
        val was = online
        online = nowOnline
        if (was != nowOnline) {
            Status.networkChanged(app, nowOnline)
            WebHost.network(app, nowOnline)
        }
        if (nowOnline && (!was || becameValidated)) retrySync(app)
    }

    /**
     * APK 1.7.0, main thread: a job got a network from Android (the phone's HeartbeatJob). Its requests and the page's go through
     * it until jobEnded; and when the app's own view said "offline" (an old value), it is online now: the page hears it, and so do
     * the notification and the widget.
     */
    fun jobStarted(ctx: Context, network: Network) {
        val app = ctx.applicationContext
        jobNetwork = network
        try {
            val cm = app.getSystemService(ConnectivityManager::class.java)
            if (cm.boundNetworkForProcess == null && cm.bindProcessToNetwork(network)) boundByJob = network
        } catch (_: Exception) { /* not bound: the page goes out on the default network, which the job opened as well */ }
        if (!online) update(app, nowOnline = true, becameValidated = false)
    }

    /** APK 1.7.0, main thread: the job ended (or Android stopped it): its network and the binding go */
    fun jobEnded(ctx: Context) {
        jobNetwork = null
        unbind(ctx.applicationContext)
    }

    /**
     * APK 1.7.0, main thread, the phone only (Edition.onResume): the app is on screen, where Android does not block its network.
     * An old "offline" of the process becomes "online" when the default network offers internet. Never the other way here (in the
     * background Android hides the network from an app, and an "offline" from that would stay).
     */
    fun refreshOnScreen(ctx: Context) {
        if (online) return
        val app = ctx.applicationContext
        val has = try {
            val cm = app.getSystemService(ConnectivityManager::class.java)
            cm.activeNetwork?.let { cm.getNetworkCapabilities(it) }?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
        } catch (_: Exception) { false }
        if (has) update(app, nowOnline = true, becameValidated = false)
    }

    private fun unbind(app: Context) {
        val n = boundByJob ?: return
        boundByJob = null
        try {
            val cm = app.getSystemService(ConnectivityManager::class.java)
            if (cm.boundNetworkForProcess == n) cm.bindProcessToNetwork(null)
        } catch (_: Exception) { }
    }

    /** right away, then after 3, 10 and 30 seconds (the page also retries every few seconds on its own) */
    private fun retrySync(app: Context) {
        for (delay in longArrayOf(0, 3_000, 10_000, 30_000)) Main.later(delay) {
            if (online && (delay == 0L || Status.current.waiting > 0)) WebHost.sync(app, loadIfMissing = Status.current.waiting > 0)
        }
    }
}

/** APK 1.7.0: the network decisions of Net that need no Android (JVM tests) */
internal object NetRule {
    /** the app may try to reach the server: it sees a network, or a running job holds one Android gave it */
    fun usable(online: Boolean, jobHasNetwork: Boolean): Boolean = online || jobHasNetwork

    /**
     * A job's network (or the process's binding to it: bound) and the default network is now another one, or none (lost: null): it
     * goes at once, or every request of the app would go to a network that is not the default any more.
     */
    fun <T> unbind(bound: T?, defaultNow: T?): Boolean = bound != null && bound != defaultNow
}
