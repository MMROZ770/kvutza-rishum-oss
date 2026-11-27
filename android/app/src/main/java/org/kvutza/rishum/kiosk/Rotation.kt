package org.kvutza.rishum.kiosk

import android.app.Activity
import android.content.Context
import android.content.pm.ActivityInfo
import org.kvutza.rishum.Prefs
import org.kvutza.rishum.R

/**
 * Screen rotation on a managed tablet (round 12). A locked tablet cannot reach Android's auto-rotate switch (quick settings
 * are closed in lock task mode), and on the Galaxy Tab A11 it is off by default, so the app follows the rotation sensor
 * itself: "auto" turns with the tablet (portrait or landscape) whatever that switch says. The gate's rotate button cycles
 * auto → portrait → landscape, for a tablet in a stand or lying flat. A phone, or a tablet that is not managed, keeps Android's
 * own behaviour.
 */
object Rotation {
    private val MODES = listOf("auto", "portrait", "landscape")

    fun mode(ctx: Context): String = Prefs.of(ctx).getString("rotation", "auto")?.takeIf { it in MODES } ?: "auto"

    fun apply(act: Activity) {
        act.requestedOrientation = if (!Kiosk.isOwner(act)) ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED else when (mode(act)) {
            "portrait" -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
            "landscape" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            else -> ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR
        }
    }

    /** a mode chosen in the display window (kiosk/Display.kt), saved and applied */
    fun set(act: Activity, m: String) {
        if (m !in MODES) return
        Prefs.of(act).edit().putString("rotation", m).apply()
        apply(act)
    }

    fun label(ctx: Context): String = ctx.getString(when (mode(ctx)) {
        "portrait" -> R.string.rotation_portrait
        "landscape" -> R.string.rotation_landscape
        else -> R.string.rotation_auto
    })
}
