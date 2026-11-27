package org.kvutza.rishum.kiosk

import android.app.Activity
import android.app.admin.DeviceAdminReceiver
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.PersistableBundle
import org.kvutza.rishum.BuildConfig
import org.kvutza.rishum.StatusService

/**
 * The device admin. It becomes the device owner from the QR code in the setup wizard (or: adb shell dpm set-device-owner).
 * The tablet edition only: the phone edition's manifest has none of the three components here, and they do nothing there.
 */
class AdminReceiver : DeviceAdminReceiver() {
    override fun onEnabled(context: Context, intent: Intent) {
        if (BuildConfig.PHONE) return
        Kiosk.apply(context)
        StatusService.startIfNeeded(context)
    }

    /** Android 9 and older finish the QR provisioning here; newer versions go through the two activities below first */
    override fun onProfileProvisioningComplete(context: Context, intent: Intent) {
        if (BuildConfig.PHONE) return
        Kiosk.provisioned(context, extras(intent)?.getString("kiosk"))
        saveInstallToken(context, extras(intent))
        StatusService.startIfNeeded(context)
        Kiosk.bringUp(context)          // APK 1.6.2: as the home screen (Kiosk.bringUp)
    }
}

/** round 15: the QR code carries an install code; the page enrolls the tablet with it on the first start (approved for the registrars) */
private fun saveInstallToken(ctx: Context, extras: PersistableBundle?) {
    val token = extras?.getString("installToken")?.trim().orEmpty()
    if (Regex("^[A-Za-z0-9_-]{20,80}$").matches(token)) org.kvutza.rishum.Prefs.of(ctx).edit().putString("installToken", token).apply()
}

@Suppress("DEPRECATION")
private fun extras(intent: Intent): PersistableBundle? =
    if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(DevicePolicyManager.EXTRA_PROVISIONING_ADMIN_EXTRAS_BUNDLE, PersistableBundle::class.java)
    else intent.getParcelableExtra(DevicePolicyManager.EXTRA_PROVISIONING_ADMIN_EXTRAS_BUNDLE)

/** Setup wizard, Android 10+: "which mode?" The answer is always a fully managed device (this app as the device owner). */
class ProvisioningModeActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (BuildConfig.PHONE) { finish(); return }
        val result = Intent().putExtra(DevicePolicyManager.EXTRA_PROVISIONING_MODE, DevicePolicyManager.PROVISIONING_MODE_FULLY_MANAGED_DEVICE)
        extras(intent)?.let { result.putExtra(DevicePolicyManager.EXTRA_PROVISIONING_ADMIN_EXTRAS_BUNDLE, it) }
        setResult(RESULT_OK, result)
        finish()
    }
}

/** Setup wizard, Android 10+: the app is the device owner now; apply the kiosk policies before the wizard ends. */
class PolicyComplianceActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (BuildConfig.PHONE) { finish(); return }
        Kiosk.provisioned(this, extras(intent)?.getString("kiosk"))
        saveInstallToken(this, extras(intent))
        StatusService.startIfNeeded(this)
        setResult(RESULT_OK)
        finish()
    }
}
