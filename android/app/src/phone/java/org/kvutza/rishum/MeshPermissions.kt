package org.kvutza.rishum

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.bluetooth.BluetoothAdapter
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import org.kvutza.rishum.mesh.Mesh

/**
 * APK 1.7.0: what the phone asks for the Bluetooth mesh (the plan, section 7; the user's decisions 4 and 5), each once, one at a time,
 * with a short word before Android's own window:
 * 1. "Nearby devices" (BLUETOOTH_SCAN with neverForLocation, BLUETOOTH_ADVERTISE, BLUETOOTH_CONNECT), Android 12 and up. On Android 8
 *    to 11 the location permission instead: Android wants it for a Bluetooth scan (the app never reads the location).
 * 2. "Alarms & reminders" (SCHEDULE_EXACT_ALARM), Android 12 and up when it is off: the search starts by itself before every seder.
 * Not asked on the very first start (the notifications' question comes first, MainActivity). Turned down: not asked again by itself;
 * the details window (MeshPanel, a tap on the indicator) offers it, and Android's app settings once Android stops asking.
 * Never REQUEST_IGNORE_BATTERY_OPTIMIZATIONS: the window points to the battery settings instead.
 */
object MeshPermissions {
    private const val REQUEST = 7301

    fun needed(): Array<String> = if (Build.VERSION.SDK_INT >= 31)
        arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_ADVERTISE, Manifest.permission.BLUETOOTH_CONNECT)
        else arrayOf(Manifest.permission.ACCESS_FINE_LOCATION)

    fun granted(ctx: Context) = needed().all { ContextCompat.checkSelfPermission(ctx, it) == PackageManager.PERMISSION_GRANTED }

    private fun supported(ctx: Context) = ctx.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)

    private fun prefs(ctx: Context) = ctx.getSharedPreferences("mesh", Context.MODE_PRIVATE)

    fun maybeAsk(act: Activity) {
        if (!supported(act) || act.isFinishing) return
        val p = prefs(act)
        if (!p.contains("firstSeen")) {
            p.edit().putLong("firstSeen", System.currentTimeMillis()).apply()
            if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(act, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        }
        if (showing) return
        if (!granted(act)) {
            if (p.getBoolean("nearbyAsked", false)) return
            p.edit().putBoolean("nearbyAsked", true).apply()
            explain(act, "רשת הבלוטוס", nearbyText(), "המשך") { request(act) }
            return
        }
        if (!MeshSchedule.exactAllowed(act) && !p.getBoolean("alarmsAsked", false)) {
            p.edit().putBoolean("alarmsAsked", true).apply()
            explain(act, "חיפוש לפני כל סדר",
                "כדי שהחיפוש יתחיל לבד 15 דקות לפני כל סדר, גם כשהאפליקציה סגורה, צריך להפעיל לאפליקציה את \"שעונים מעוררים ותזכורות\" בחלון הבא.",
                "להגדרות") { openAlarms(act) }
        }
    }

    private fun nearbyText() = if (Build.VERSION.SDK_INT >= 31)
        "האפליקציה מעבירה רישומי נוכחות בבלוטוס בין המכשירים של הישיבה כשאין אינטרנט, עד שאחד מהם מגיע לרשת. הרישומים מוצפנים, והמכשיר שמעביר אותם לא רואה את התוכן.\n\nלשם כך צריך לאשר בחלון הבא \"מכשירים בקרבת מקום\"."
    else "האפליקציה מעבירה רישומי נוכחות בבלוטוס בין המכשירים של הישיבה כשאין אינטרנט, עד שאחד מהם מגיע לרשת. הרישומים מוצפנים, והמכשיר שמעביר אותם לא רואה את התוכן.\n\nבגרסה הזו של אנדרואיד צריך לאשר בחלון הבא את הרשאת המיקום: אנדרואיד מחייב אותה כדי לחפש מכשירים בבלוטוס. האפליקציה לא קוראת את המיקום."

    @Volatile private var showing = false

    private fun explain(act: Activity, title: String, text: String, go: String, then: () -> Unit) {
        showing = true
        try {
            AlertDialog.Builder(act).setTitle(title).setMessage(text)
                .setPositiveButton(go) { _, _ -> then() }
                .setNegativeButton("לא עכשיו", null)
                .setOnDismissListener { showing = false }
                .show().window?.decorView?.layoutDirection = View.LAYOUT_DIRECTION_RTL
        } catch (_: Exception) { showing = false }
    }

    /** Android's window; once Android stops showing it (turned down twice), the app's settings */
    fun request(act: Activity) {
        val p = prefs(act)
        val askedBefore = p.getBoolean("nearbyRequested", false)
        val androidWouldAsk = needed().any { ActivityCompat.shouldShowRequestPermissionRationale(act, it) }
        if (askedBefore && !androidWouldAsk && !granted(act)) { openAppSettings(act); return }
        p.edit().putBoolean("nearbyRequested", true).apply()
        ActivityCompat.requestPermissions(act, needed(), REQUEST)
    }

    fun openAlarms(act: Activity) {
        if (Build.VERSION.SDK_INT < 31) return
        start(act, Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:${act.packageName}"))) || openAppSettings(act)
    }

    fun openAppSettings(act: Activity): Boolean =
        start(act, Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${act.packageName}")))

    fun openBluetooth(act: Activity) {
        val canAsk = Build.VERSION.SDK_INT < 31 || ContextCompat.checkSelfPermission(act, Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED
        if (canAsk && start(act, Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE))) return
        start(act, Intent(Settings.ACTION_BLUETOOTH_SETTINGS))
    }

    private fun start(act: Activity, i: Intent): Boolean = try { act.startActivity(i); true } catch (_: Exception) { false }
}

/**
 * APK 1.7.0: the details window of the mesh (a tap on the page's indicator, RishumNative.meshOpen): what goes on now (searching until
 * when, connected to whom, how many it carries, what was sent), what is missing (the permission, Bluetooth, the alarms), and a button
 * for each. Texts: MeshText.panel.
 */
object MeshPanel {
    fun show(act: Activity) {
        if (act.isFinishing) return
        val s = Mesh.state
        val pad = (16 * act.resources.displayMetrics.density).toInt()
        val column = LinearLayout(act).apply { orientation = LinearLayout.VERTICAL; layoutDirection = View.LAYOUT_DIRECTION_RTL; setPadding(pad, pad / 2, pad, 0) }
        for (line in Mesh.panelLines()) column.addView(TextView(act).apply { text = line; textSize = 15f; setPadding(0, pad / 4, 0, pad / 4); textDirection = View.TEXT_DIRECTION_RTL })
        var dialog: AlertDialog? = null
        fun button(label: String, action: () -> Unit) = column.addView(Button(act, null, android.R.attr.borderlessButtonStyle).apply {
            text = label; setOnClickListener { dialog?.dismiss(); action() }
        })
        if (s.bluetooth == "no-permission") button("מתן הרשאה") { MeshPermissions.request(act) }
        if (s.bluetooth == "off") button("הדלקת בלוטוס") { MeshPermissions.openBluetooth(act) }
        if (!s.alarms && s.bluetooth != "unsupported") button("שעונים מעוררים ותזכורות") { MeshPermissions.openAlarms(act) }
        if (s.paused) button("המשך החיפוש") { Mesh.resume() }
        else if (s.radio && s.windowEnd != null) button(org.kvutza.rishum.mesh.MeshText.ACTION_PAUSE) { Mesh.pause() }
        if (s.bluetooth != "unsupported") {
            column.addView(TextView(act).apply {
                text = "כדי שהחיפוש לא ייעצר ברקע (בפרט בטלפוני סמסונג): בהגדרות האפליקציה, בסוללה, לבחור \"ללא הגבלה\"."
                textSize = 13f; setPadding(0, pad / 2, 0, 0); textDirection = View.TEXT_DIRECTION_RTL
            })
            button("הגדרות הסוללה") { MeshPermissions.openAppSettings(act) }
        }
        try {
            dialog = AlertDialog.Builder(act).setTitle("רשת הבלוטוס").setView(ScrollView(act).apply { addView(column) })
                .setNegativeButton("סגירה", null).show()
            dialog.window?.decorView?.layoutDirection = View.LAYOUT_DIRECTION_RTL
        } catch (_: Exception) { }
    }
}
