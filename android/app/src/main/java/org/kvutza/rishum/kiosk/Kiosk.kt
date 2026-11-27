package org.kvutza.rishum.kiosk

import android.app.admin.DevicePolicyManager
import android.app.admin.SystemUpdatePolicy
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.os.UserManager
import android.provider.MediaStore
import android.provider.Settings
import org.json.JSONObject
import org.kvutza.rishum.BuildConfig
import org.kvutza.rishum.Main
import org.kvutza.rishum.Prefs
import org.kvutza.rishum.WebHost
import java.time.Instant
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

/**
 * The kiosk: a registrar's tablet where this app is the device owner. While locked, only this app runs; it is the home screen,
 * starts after a reboot, runs in lock task mode (no status bar, home or recents), and the registrar cannot get around it:
 * no safe mode, no factory reset from Settings, no new users, no installs from unknown sources, no USB debugging (release builds).
 * APK 1.7.0: Bluetooth stays on while locked, and Settings may not change it (KioskBluetooth.kt).
 *
 * An admin releases a tablet from the system's devices screen until a set time (the app hears it within a minute), or on the
 * tablet itself without a connection: 5 presses on volume down and the local release code (30 minutes). When the time is up
 * it locks again by itself.
 */
object Kiosk {
    private const val LOCAL_RELEASE_MS = 30 * 60_000L
    private val HOME_ALIAS = "org.kvutza.rishum.HomeAlias"

    /** always on while the app is the device owner, released or not */
    private val ALWAYS = buildList {
        add(UserManager.DISALLOW_SAFE_BOOT)
        add(UserManager.DISALLOW_ADD_USER)
        add(UserManager.DISALLOW_INSTALL_UNKNOWN_SOURCES)
        if (Build.VERSION.SDK_INT >= 29) add(UserManager.DISALLOW_INSTALL_UNKNOWN_SOURCES_GLOBALLY)
    }

    /** only while locked (an admin who released the tablet may need them, e.g. to reset it) */
    private val WHILE_LOCKED = buildList {
        add(UserManager.DISALLOW_FACTORY_RESET)
        add(UserManager.DISALLOW_CONFIG_DATE_TIME)
        add(UserManager.DISALLOW_MOUNT_PHYSICAL_MEDIA)
        add(UserManager.DISALLOW_USB_FILE_TRANSFER)
        add(UserManager.DISALLOW_MODIFY_ACCOUNTS)
        if (Build.VERSION.SDK_INT >= 28) add(UserManager.DISALLOW_SYSTEM_ERROR_DIALOGS)
    }

    /**
     * USB debugging is blocked while locked, except in a test build, or when an adb session asked to keep it (QaReceiver: only
     * a shell that is already connected can ask, so a test tablet is not cut off from the PC the moment the lock starts).
     */
    private fun blockAdb(ctx: Context) = !BuildConfig.DEBUG && !Prefs.of(ctx).getBoolean("qaKeepAdb", false)

    fun admin(ctx: Context) = ComponentName(ctx, AdminReceiver::class.java)
    private fun dpm(ctx: Context) = ctx.getSystemService(DevicePolicyManager::class.java)

    /** the phone edition is never the device owner (its manifest has no device admin): every kiosk path below is off there */
    fun isOwner(ctx: Context): Boolean = !BuildConfig.PHONE && try { dpm(ctx).isDeviceOwnerApp(ctx.packageName) } catch (_: Exception) { false }

    /** the QR code may provision a managed tablet without the lock ("kiosk": "false" in the admin extras) */
    private fun kioskWanted(ctx: Context) = Prefs.of(ctx).getBoolean("kioskEnabled", true)

    fun releasedUntil(ctx: Context): Long = Prefs.of(ctx).getLong("releasedUntil", 0)
    fun isReleased(ctx: Context) = releasedUntil(ctx) > System.currentTimeMillis()

    /** Should the tablet be locked right now (KioskRule.locked: a release whose time is up counts as locked at once) */
    fun isLocked(ctx: Context): Boolean {
        val owner = isOwner(ctx)
        return owner && KioskRule.locked(owner, kioskWanted(ctx), releasedUntil(ctx), System.currentTimeMillis())
    }

    /** Applies the policies for the current state. Safe to call often (after boot, on every change, from the activity). */
    fun apply(ctx: Context) {
        if (BuildConfig.PHONE || !isOwner(ctx)) return
        val app = ctx.applicationContext
        val d = dpm(app)
        val a = admin(app)
        try {
            for (r in ALWAYS) d.addUserRestriction(a, r)
            homeScreen(app, d, a, true)
            grantPermissions(app, d, a)
            if (Build.VERSION.SDK_INT >= 30) d.setAutoTimeEnabled(a, true) else @Suppress("DEPRECATION") d.setAutoTimeRequired(a, true)
            // round 16 (the user): the screen goes off after N minutes without a touch, also while charging (it used to stay on on its
            // stand). N comes from the server (the tablets settings, default 15; 0 = Android's own). Off returns to the code screen.
            d.setGlobalSetting(a, Settings.Global.STAY_ON_WHILE_PLUGGED_IN, "0")
            val minutes = Prefs.of(app).getInt("screenOffMinutes", 15)
            if (minutes > 0 && Build.VERSION.SDK_INT >= 28) {
                try { d.setSystemSetting(a, Settings.System.SCREEN_OFF_TIMEOUT, (minutes * 60_000).toString()) } catch (_: Exception) { }
            }
            // system updates install at night (2:00 to 5:00), not in the middle of a seder
            d.setSystemUpdatePolicy(a, SystemUpdatePolicy.createWindowedInstallPolicy(120, 300))
            // round 12: only Android's own accessibility services (a leftover kiosk app's service could read every screen)
            d.setPermittedAccessibilityServices(a, emptyList())
            if (isLocked(app)) lock(app, d, a) else unlock(app, d, a)
        } catch (_: SecurityException) { }
        // APK 1.7.0 (the user's decision): Bluetooth on and out of Settings' reach while locked; a release lifts both (KioskBluetooth.kt).
        // After the try: a policy above that failed does not leave Bluetooth as it was.
        KioskBluetooth.apply(app, d, a, isLocked(app))
        Main.post { WebHost.currentActivity()?.onKioskChanged() }
    }

    private fun lock(ctx: Context, d: DevicePolicyManager, a: ComponentName) {
        // round 12: only this app. The camera and the file picker are allowed just while an upload is open (allowHelpers):
        // allowed all the time, a double press on the power key opened the camera, and from it the gallery and its settings.
        d.setLockTaskPackages(a, arrayOf(ctx.packageName))
        if (Build.VERSION.SDK_INT >= 28) d.setLockTaskFeatures(a, DevicePolicyManager.LOCK_TASK_FEATURE_SYSTEM_INFO or DevicePolicyManager.LOCK_TASK_FEATURE_GLOBAL_ACTIONS)
        d.setStatusBarDisabled(a, true)
        d.setKeyguardDisabled(a, true)
        for (r in WHILE_LOCKED) d.addUserRestriction(a, r)
        if (blockAdb(ctx)) d.addUserRestriction(a, UserManager.DISALLOW_DEBUGGING_FEATURES) else d.clearUserRestriction(a, UserManager.DISALLOW_DEBUGGING_FEATURES)
    }

    private fun unlock(ctx: Context, d: DevicePolicyManager, a: ComponentName) {
        // The screen leaves lock task by itself first. Taking the app off the allow list while it is still locked ends lock task
        // too, but sends its task to the back: on a Galaxy Tab A11 a Settings screen left open from before the lock came forward
        // instead of the app with its orange banner. So: stop, clear the list (otherwise the app would lock again on its next
        // launch, lockTaskMode="if_whitelisted"), and bring the app back to the front.
        val act = WebHost.currentActivity()
        val wasLocked = ctx.getSystemService(android.app.ActivityManager::class.java).lockTaskModeState != android.app.ActivityManager.LOCK_TASK_MODE_NONE
        if (wasLocked && act != null) try { act.stopLockTask() } catch (_: Exception) { }
        d.setLockTaskPackages(a, arrayOf())
        // APK 1.6.2: as the home screen (bringUp), so the app stays in the home task for the next lock and the next update
        if (wasLocked) bringUp(ctx, Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
        d.setStatusBarDisabled(a, false)
        // Samsung's lock screen stays off while released too: the tablet has no lock code anyway, and turning it back on
        // here showed a lock screen after the release that went black after the swipe (Galaxy Tab A11). The app's own
        // "who is registering now?" screen is the lock (round 11). "Remove the lock for good" turns it back on.
        for (r in WHILE_LOCKED) d.clearUserRestriction(a, r)
        d.clearUserRestriction(a, UserManager.DISALLOW_DEBUGGING_FEATURES)
        if (!kioskWanted(ctx)) homeScreen(ctx, d, a, false)
    }

    /**
     * APK 1.6.2: the intent that opens the app as the home screen (HomeAlias, the persistent home of a managed tablet), or null when
     * it is not the home screen here. No component is named on purpose: Android treats an activity as the home screen only when a
     * home intent resolved to it (an app that names its own component gets an ordinary task). Limited to this package, so nothing
     * else can answer it.
     */
    fun homeIntent(ctx: Context): Intent? {
        if (BuildConfig.PHONE || !isOwner(ctx) || !kioskWanted(ctx)) return null
        val i = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).setPackage(ctx.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val hit = try { ctx.packageManager.resolveActivity(i, 0)?.activityInfo } catch (_: Exception) { null }
        return if (hit?.packageName == ctx.packageName) i else null
    }

    /**
     * APK 1.6.2 (HANDOFF 2): the app comes up as the home screen, not as an ordinary task (after a reboot or an update, after a
     * release). An ordinary task (NEW_TASK from BootReceiver) dies with the update, and Android showed the task under it for a
     * second or two (Settings opened during a release, or the recents screen) with the lock off. The home task is the bottom
     * one: when its activity goes, Android starts the home screen again, which is this app. Not the home screen here (a phone,
     * a managed tablet without the kiosk): the app's own activity, as before.
     */
    fun bringUp(ctx: Context, extraFlags: Int = 0) {
        val home = homeIntent(ctx)
        try { ctx.startActivity(home?.addFlags(extraFlags) ?: Intent(ctx, org.kvutza.rishum.MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or extraFlags)) }
        catch (_: Exception) { if (home != null) try { ctx.startActivity(Intent(ctx, org.kvutza.rishum.MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or extraFlags)) } catch (_: Exception) { } }
    }

    /** an upload is opening (true): the camera and the file picker may come up; the app's next resume takes them off again */
    fun allowHelpers(ctx: Context, on: Boolean) {
        val app = ctx.applicationContext
        if (!isOwner(app) || !isLocked(app)) return
        try { dpm(app).setLockTaskPackages(admin(app), if (on) lockTaskPackages(app) else arrayOf(app.packageName)) } catch (_: Exception) { }
    }

    /** This app, and the camera and file picker it opens for an upload (they cannot open anything else in lock task mode) */
    private fun lockTaskPackages(ctx: Context): Array<String> {
        val pm = ctx.packageManager
        val helpers = listOf(Intent(MediaStore.ACTION_IMAGE_CAPTURE), Intent(Intent.ACTION_GET_CONTENT).setType("*/*").addCategory(Intent.CATEGORY_OPENABLE))
            .mapNotNull { pm.resolveActivity(it, PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName }
            .filter { it != "android" }
        return (listOf(ctx.packageName) + helpers).distinct().toTypedArray()
    }

    private fun homeScreen(ctx: Context, d: DevicePolicyManager, a: ComponentName, on: Boolean) {
        val alias = ComponentName(ctx, HOME_ALIAS)
        ctx.packageManager.setComponentEnabledSetting(alias,
            if (on) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP)
        if (on) d.addPersistentPreferredActivity(a, IntentFilter(Intent.ACTION_MAIN).apply {
            addCategory(Intent.CATEGORY_HOME); addCategory(Intent.CATEGORY_DEFAULT)
        }, alias)
        else d.clearPackagePersistentPreferredActivities(a, ctx.packageName)
    }

    /**
     * Notifications, and what the in-app Wi-Fi picker needs to list networks (kiosk/WifiPicker.kt): a device owner grants
     * these to itself, so a locked tablet never shows a permission prompt. The location permission is used only for the Wi-Fi
     * scan and the current network's name (Android requires it for both); the app never reads the location.
     * APK 1.7.0: BLUETOOTH_CONNECT (Android 12 and up), to turn Bluetooth on while locked (KioskBluetooth.kt). Not a sensor
     * permission, so a tablet set up through adb gets it too.
     */
    private fun grantPermissions(ctx: Context, d: DevicePolicyManager, a: ComponentName) {
        val wanted = buildList {
            if (Build.VERSION.SDK_INT >= 31) add(android.Manifest.permission.BLUETOOTH_CONNECT)
            if (Build.VERSION.SDK_INT >= 33) { add(android.Manifest.permission.POST_NOTIFICATIONS); add(android.Manifest.permission.NEARBY_WIFI_DEVICES) }
            add(android.Manifest.permission.ACCESS_FINE_LOCATION)
            add(android.Manifest.permission.ACCESS_COARSE_LOCATION)
        }
        for (p in wanted) try { d.setPermissionGrantState(a, ctx.packageName, p, DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED) } catch (_: Exception) { }
    }

    // ===== release and lock =====

    /** source: "server" (the devices screen) or "local" (the release code on the tablet) */
    fun release(ctx: Context, until: Long, source: String) {
        if (BuildConfig.PHONE) return
        Prefs.of(ctx).edit().putLong("releasedUntil", until).putString("releaseSource", source).apply()
        apply(ctx)
    }

    fun relock(ctx: Context) {
        if (BuildConfig.PHONE) return
        Prefs.of(ctx).edit().putLong("releasedUntil", 0).remove("releaseSource").apply()
        apply(ctx)
    }

    /**
     * "Lock now" on the tablet: it beats the server's release until the next one. The server keeps answering "released until X"
     * until X passes or an admin locks it; that same release is ignored from now on, and only a new release (another X) opens
     * the tablet again. (Before, the next report released the tablet right after it was locked.)
     */
    fun relockNow(ctx: Context) {
        if (BuildConfig.PHONE) return
        val p = Prefs.of(ctx)
        p.edit().putLong("ignoreServerUntil", p.getLong("serverUntil", 0)).apply()
        relock(ctx)
    }

    /**
     * A release whose time is up locks again, also with no connection. Every minute (StatusService) and on every return to the
     * screen. APK 1.7.0: also the backstop that turns Bluetooth on again in a locked tablet (KioskBluetooth.kt).
     */
    fun checkExpiry(ctx: Context) {
        if (BuildConfig.PHONE) return
        val until = releasedUntil(ctx)
        if (until != 0L && until <= System.currentTimeMillis()) relock(ctx)
        KioskBluetooth.ensure(ctx)
    }

    /** The server's answer to the report. A release made on the tablet with the code is not cut short by the server. */
    fun fromServer(ctx: Context, kiosk: String, releasedUntilIso: String?) {
        if (BuildConfig.PHONE || !isOwner(ctx)) return
        val source = Prefs.of(ctx).getString("releaseSource", null)
        val p = Prefs.of(ctx)
        if (kiosk == "released") {
            val until = try { Instant.parse(releasedUntilIso).toEpochMilli() } catch (_: Exception) { return }
            p.edit().putLong("serverUntil", until).apply()
            if (until == p.getLong("ignoreServerUntil", -1)) return          // locked on the tablet after this release
            if (source == "local" && releasedUntil(ctx) > until) return
            if (until != releasedUntil(ctx)) release(ctx, until, "server")
        } else {
            p.edit().remove("serverUntil").remove("ignoreServerUntil").apply()
            if (source == "server" && isReleased(ctx)) relock(ctx)
        }
    }

    /** The local release code (6 to 8 digits), checked against the hash the server sent in its last answer */
    fun tryPin(ctx: Context, pin: String): Boolean? {
        if (BuildConfig.PHONE) return null
        val saved = Prefs.of(ctx).getString("pin", null)?.let { try { JSONObject(it) } catch (_: Exception) { null } } ?: return null
        val salt = saved.optString("salt")
        val iterations = saved.optInt("iterations", 120_000)
        val spec = PBEKeySpec(pin.toCharArray(), salt.toByteArray(Charsets.UTF_8), iterations, 256)
        val hash = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded.joinToString("") { "%02x".format(it) }
        if (hash != saved.optString("hash")) return false
        release(ctx, System.currentTimeMillis() + LOCAL_RELEASE_MS, "local")
        return true
    }

    fun hasPin(ctx: Context) = Prefs.of(ctx).getString("pin", null) != null

    /** Removes the lock for good: the app stops being the device owner (the tablet needs a factory reset and the QR to lock again). */
    fun removeOwner(ctx: Context) {
        if (BuildConfig.PHONE || !isOwner(ctx)) return
        val d = dpm(ctx)
        val a = admin(ctx)
        try {
            unlock(ctx, d, a)
            d.setKeyguardDisabled(a, false)
            for (r in ALWAYS + WHILE_LOCKED) d.clearUserRestriction(a, r)
            KioskBluetooth.clear(d, a)
            homeScreen(ctx, d, a, false)
            @Suppress("DEPRECATION") d.clearDeviceOwnerApp(ctx.packageName)
        } catch (_: Exception) { }
        Main.post { WebHost.currentActivity()?.onKioskChanged() }
    }

    /** From the QR code's admin extras ("kiosk": "false" for a managed tablet without the lock) */
    fun provisioned(ctx: Context, kiosk: String?) {
        if (BuildConfig.PHONE) return
        Prefs.of(ctx).edit().putBoolean("kioskEnabled", kiosk?.lowercase() != "false").apply()
        apply(ctx)
    }
}
