package org.kvutza.rishum.kiosk

import android.annotation.SuppressLint
import android.app.admin.DevicePolicyManager
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.os.UserManager
import android.util.Log
import androidx.core.content.ContextCompat
import org.kvutza.rishum.BuildConfig
import org.kvutza.rishum.Main

/**
 * Bluetooth stays on in a locked tablet (the user's decision, APK 1.7.0; the decisions are in KioskRule). The tablets join the
 * Bluetooth mesh later; until then this only keeps the adapter on, with no scan and no advertising.
 *
 * - **On:** BluetoothAdapter.enable(). Deprecated from Android 13 and refused there to ordinary apps that target 13 or later, but a
 *   device owner is exempt (the reference of enable(): "Deprecation Exemptions: Device Owner (DO), Profile Owner (PO) and system
 *   apps"; in the code, BtPermissionUtils.callerCanToggle). It needs BLUETOOTH_CONNECT from Android 12, which the device owner
 *   grants itself (Kiosk.grantPermissions), and BLUETOOTH_ADMIN up to Android 11 (granted at install). It works under
 *   DISALLOW_CONFIG_BLUETOOTH: only DISALLOW_BLUETOOTH stops it.
 * - **When:** every Kiosk.apply (boot, the app's start, every return to the screen, the lock), every change of the adapter's state
 *   (ACTION_STATE_CHANGED, while the process lives: a kiosk tablet's service keeps it), and the minute's tick (Kiosk.checkExpiry).
 *   At most every 5 seconds; a change held back by them gets one more try when they pass (KioskRule.bluetoothRetryIn). Only an
 *   enable() that fails with no change of state waits for the minute's tick: within a minute at most.
 * - **Settings:** DISALLOW_CONFIG_BLUETOOTH while locked. Android's reference says it does not by itself stop turning Bluetooth on or
 *   off (a quick settings tile may still do it); a locked tablet has no status bar and no Settings anyway (lock task), and if the
 *   adapter goes off all the same, the app turns it on again (within a minute at most).
 */
object KioskBluetooth {
    private const val TAG = "RishumBt"
    @Volatile private var watching = false
    @Volatile private var lastTry = 0L
    @Volatile private var retryPending = false

    private fun adapter(ctx: Context): BluetoothAdapter? =
        try { ctx.getSystemService(BluetoothManager::class.java)?.adapter } catch (_: Exception) { null }

    /** BluetoothAdapter.getState(), or null when it cannot be read */
    private fun state(a: BluetoothAdapter): Int? = try { a.state } catch (_: Exception) { null }

    /** From Kiosk.apply, after the lock or the release: the Settings restriction follows the lock, and a locked tablet's adapter is on */
    fun apply(ctx: Context, d: DevicePolicyManager, a: ComponentName, locked: Boolean) {
        if (BuildConfig.PHONE) return
        watch(ctx)
        try {
            if (KioskRule.restrictBluetooth(locked)) d.addUserRestriction(a, UserManager.DISALLOW_CONFIG_BLUETOOTH)
            else d.clearUserRestriction(a, UserManager.DISALLOW_CONFIG_BLUETOOTH)
        } catch (_: Exception) { }
        ensure(ctx, locked)
    }

    /** "Remove the lock for good": Settings may change Bluetooth again (the app stops turning it on: it is not the device owner) */
    fun clear(d: DevicePolicyManager, a: ComponentName) {
        try { d.clearUserRestriction(a, UserManager.DISALLOW_CONFIG_BLUETOOTH) } catch (_: Exception) { }
    }

    /** Turns the adapter on when the tablet is locked and it is off (nothing on a tablet without Bluetooth) */
    @SuppressLint("MissingPermission")     // BLUETOOTH_CONNECT: checked below; the device owner grants it to itself
    fun ensure(ctx: Context, locked: Boolean = Kiosk.isLocked(ctx)) {
        if (BuildConfig.PHONE) return
        val app = ctx.applicationContext
        val adapter = adapter(app) ?: return
        val now = System.currentTimeMillis()
        val state = state(adapter)
        if (!KioskRule.turnBluetoothOn(locked, state, lastTry, now)) {
            // off again within 5 seconds of a try (its broadcast came inside the window): one more try when they pass
            KioskRule.bluetoothRetryIn(locked, state, lastTry, now)?.let { retryLater(app, it) }
            return
        }
        lastTry = now
        if (Build.VERSION.SDK_INT >= 31 && ContextCompat.checkSelfPermission(app, android.Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
            Log.w(TAG, "locked and off, but no BLUETOOTH_CONNECT")
            return
        }
        val ok = try { @Suppress("DEPRECATION") adapter.enable() } catch (e: Exception) { Log.w(TAG, "enable: ${e.javaClass.simpleName}"); false }
        Log.i(TAG, "locked and off: enable -> $ok")
    }

    /** One delayed ensure at a time; it reads the lock and the state again when it runs */
    private fun retryLater(app: Context, ms: Long) {
        if (retryPending) return
        retryPending = true
        Main.later(ms) { retryPending = false; ensure(app) }
    }

    /** The adapter's changes, once per process. ACTION_STATE_CHANGED is a protected broadcast: only Android sends it. */
    private fun watch(ctx: Context) {
        if (watching) return
        watching = true
        try {
            ContextCompat.registerReceiver(ctx.applicationContext, object : BroadcastReceiver() {
                override fun onReceive(c: Context, i: Intent) {
                    if (i.action == BluetoothAdapter.ACTION_STATE_CHANGED) ensure(c.applicationContext)
                }
            }, IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED), ContextCompat.RECEIVER_EXPORTED)
        } catch (_: Exception) { watching = false }
    }
}
