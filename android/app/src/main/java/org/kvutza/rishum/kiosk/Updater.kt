package org.kvutza.rishum.kiosk

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import org.json.JSONObject
import org.kvutza.rishum.BuildConfig
import org.kvutza.rishum.Config
import org.kvutza.rishum.Main
import org.kvutza.rishum.Prefs
import org.kvutza.rishum.Status
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors

/**
 * A kiosk tablet updates itself: it has no Play Store, and installs from unknown sources stay blocked even when released.
 * The server's answer to the report names the version this tablet should run (the newest that an admin published for it in
 * Admin -> Tablets, or the one built into the server, dist/apk). When it is newer than this one, the tablet downloads it from
 * the address in the answer, checks its SHA-256, and installs it silently (a device owner may). Android itself refuses an APK
 * signed with any other key. Not while marks are waiting, and not while someone is using the screen: the queue is safe across
 * an update, but the app restarts, and a registrar in the middle of a seder should not see that.
 * The state of the last attempt goes into the report ("waiting 3: touch", "failed 3: checksum"), for the devices screen.
 */
object Updater {
    private val io = Executors.newSingleThreadExecutor()
    @Volatile private var busy = false
    /** the installer answered with a failure: another attempt may start (after the hour) */
    fun done() { busy = false }

    fun currentVersionCode(ctx: Context): Long = try {
        val info = ctx.packageManager.getPackageInfo(ctx.packageName, 0)
        if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()
    } catch (_: Exception) { Long.MAX_VALUE }

    private const val IDLE_MS = 2 * 60_000L

    /** "downloading 3", "waiting 3: marks", "failed 3: checksum" while that version is not installed yet; null otherwise */
    fun state(ctx: Context, current: Long): String? {
        if (BuildConfig.PHONE) return null
        val p = Prefs.of(ctx)
        val code = p.getLong("updateCode", 0)
        return if (code > current) p.getString("updateState", null)?.take(80) else null
    }

    private fun setState(ctx: Context, code: Long, text: String) {
        Prefs.of(ctx).edit().putLong("updateCode", code).putString("updateState", text).apply()
    }

    /** a copy installed from Google Play is updated by Play alone (its policy), never by the app itself */
    private fun fromPlay(ctx: Context): Boolean = try {
        val installer = if (Build.VERSION.SDK_INT >= 30) ctx.packageManager.getInstallSourceInfo(ctx.packageName).installingPackageName
            else @Suppress("DEPRECATION") ctx.packageManager.getInstallerPackageName(ctx.packageName)
        installer == "com.android.vending"
    } catch (_: Exception) { false }

    fun maybeUpdate(ctx: Context, latest: JSONObject?) {
        if (BuildConfig.PHONE) return            // the phone edition is updated by Google Play only (no install permission)
        val app = ctx.applicationContext
        if (latest == null || busy || !Kiosk.isOwner(app) || fromPlay(app)) return
        val code = latest.optLong("versionCode")
        val sha = latest.optString("apkSha256")
        if (code <= currentVersionCode(app) || !Regex("^[0-9a-f]{64}$").matches(sha)) return
        // a version that failed to install is tried again only after an hour
        val p = Prefs.of(app)
        if (p.getLong("updateFailedCode", 0) == code && System.currentTimeMillis() - p.getLong("updateFailedAt", 0) < 3_600_000) return
        if (Status.current.waiting > 0) { setState(app, code, "waiting $code: marks"); return }
        if (System.currentTimeMillis() - Main.lastTouch < IDLE_MS) { setState(app, code, "waiting $code: touch"); return }
        // the address comes from the server's answer (a path on the same site); an older server names none
        val path = latest.optString("url").takeIf { it.startsWith("/android/") } ?: "/android/rishum.apk?v=$code"
        busy = true
        setState(app, code, "downloading $code")
        io.execute {
            val file = File(app.cacheDir, "update.apk")
            try {
                val c = URL(Config.baseUrl(app) + path).openConnection() as HttpURLConnection
                c.connectTimeout = 15_000; c.readTimeout = 60_000
                if (c.responseCode != 200) throw IllegalStateException("download ${c.responseCode}")
                val digest = MessageDigest.getInstance("SHA-256")
                c.inputStream.use { input -> file.outputStream().use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) { val n = input.read(buf); if (n < 0) break; digest.update(buf, 0, n); out.write(buf, 0, n) }
                } }
                c.disconnect()
                val got = digest.digest().joinToString("") { "%02x".format(it) }
                if (got != sha) throw IllegalStateException("checksum")
                setState(app, code, "installing $code")
                val installer = app.packageManager.packageInstaller
                val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
                    setAppPackageName(app.packageName)
                    if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
                    // what this install is: the organisation's policy (the device owner), from its own store.
                    // Google Play Protect still checks it. An app Google does not know gets a "install anyway?" window that needs a
                    // person's tap and that a locked tablet cannot show, so Play Protect rejects the update (seen on a Galaxy Tab
                    // A11, Android 16, also with these flags, and also after one manual approval). The fix is on the tablet (scanning
                    // off) or at Google (the app registered); the failure is reported as "Play Protect" (UpdateReceiver).
                    setInstallReason(PackageManager.INSTALL_REASON_POLICY)
                    if (Build.VERSION.SDK_INT >= 33) setPackageSource(PackageInstaller.PACKAGE_SOURCE_STORE)
                }
                val id = installer.createSession(params)
                installer.openSession(id).use { s ->
                    s.openWrite("rishum.apk", 0, file.length()).use { out -> file.inputStream().use { it.copyTo(out) }; s.fsync(out) }
                    val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
                    val done = PendingIntent.getBroadcast(app, id, Intent(app, UpdateReceiver::class.java).putExtra("code", code), flags)
                    s.commit(done.intentSender)
                }
                // the app is replaced and restarted by the system; MY_PACKAGE_REPLACED re-applies the kiosk
            } catch (e: Exception) {
                p.edit().putLong("updateFailedCode", code).putLong("updateFailedAt", System.currentTimeMillis()).apply()
                setState(app, code, "failed $code: ${e.message ?: e.javaClass.simpleName}".take(80))
                busy = false
            } finally {
                file.delete()
            }
        }
    }
}

/** The installer's answer. Success restarts the app anyway; a failure is remembered so it is not retried every minute. */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (BuildConfig.PHONE) return
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        if (status != PackageInstaller.STATUS_SUCCESS && status != PackageInstaller.STATUS_PENDING_USER_ACTION) {
            val code = intent.getLongExtra("code", 0)
            val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "status $status"
            // Play Protect refused (or wanted to ask on the screen): named plainly, the devices screen explains what to do
            val why = if ("VERIFICATION" in message) "Play Protect" else message.take(50)
            Prefs.of(context).edit().putLong("updateFailedCode", code).putLong("updateFailedAt", System.currentTimeMillis())
                .putLong("updateCode", code).putString("updateState", "failed $code: install $why").apply()
            Updater.done()
        }
    }
}
