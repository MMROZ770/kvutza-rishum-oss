package org.kvutza.rishum.kiosk

import android.app.Activity
import android.app.AlertDialog
import android.graphics.Color
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.SeekBar
import android.widget.TextView
import org.kvutza.rishum.BuildConfig
import org.kvutza.rishum.Prefs
import org.kvutza.rishum.R

/**
 * "Display" on a managed tablet (round 13): the screen's brightness and its rotation, which a locked tablet cannot reach in
 * Android's quick settings. The brightness is this app's own window (it is the only thing on screen in the kiosk), so no
 * system setting changes: "automatic" leaves Android's brightness as it is. The choices are kept across restarts.
 * Opened from the gate ("who is registering now?") and from the site's top bar (window.RishumNative.openDisplay).
 *
 * The default is a fixed brightness, not Android's adaptive one: on the Galaxy Tab A11 the light sensor sits where a hand
 * holds the tablet, and its readings jumped between 0 and 44 lux, so the screen dropped to about 2% (as if it were about to
 * turn off) and came back, on and off, while someone was using it (the display log showed it). A fixed value stays until the
 * user changes it; "automatic" is still there for whoever chooses it.
 */
object Display {
    private const val MIN = 0.05f
    private const val DEFAULT = 0.7f

    /** -1: Android's own brightness (automatic, chosen explicitly); otherwise this app's window, 0.05 to 1 (default 0.7) */
    fun level(act: Activity): Float = Prefs.of(act).getFloat("brightness", DEFAULT)

    fun apply(act: Activity) {
        if (!Kiosk.isOwner(act)) return
        act.window?.let { w -> w.attributes = w.attributes.apply { screenBrightness = toWindow(level(act)) } }
    }

    private fun toWindow(v: Float) = if (v < 0) WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE else v.coerceIn(MIN, 1f)

    fun open(act: Activity, onChanged: () -> Unit = {}) {
        if (BuildConfig.PHONE) return            // a managed tablet's window; a phone has Android's own quick settings
        val dp = act.resources.displayMetrics.density
        fun px(v: Int) = (v * dp).toInt()
        val box = LinearLayout(act).apply { orientation = LinearLayout.VERTICAL; setPadding(px(24), px(8), px(24), 0); layoutDirection = View.LAYOUT_DIRECTION_RTL }
        lateinit var dialog: AlertDialog

        // brightness
        box.addView(TextView(act).apply { setText(R.string.display_brightness); textSize = 16f; setTextColor(Color.parseColor("#1F2A22")) })
        val auto = CheckBox(act).apply { setText(R.string.display_brightness_auto); isChecked = level(act) < 0 }
        val bar = SeekBar(act).apply {
            max = 100
            progress = if (level(act) < 0) 60 else (level(act) * 100).toInt()
            isEnabled = !auto.isChecked
        }
        fun set(v: Float) {
            Prefs.of(act).edit().putFloat("brightness", v).apply()
            apply(act)
            dialog.window?.let { w -> w.attributes = w.attributes.apply { screenBrightness = toWindow(v) } }   // the dialog shows it at once too
        }
        bar.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
            override fun onProgressChanged(s: SeekBar, p: Int, fromUser: Boolean) { if (fromUser) set((p / 100f).coerceAtLeast(MIN)) }
            override fun onStartTrackingTouch(s: SeekBar) {}
            override fun onStopTrackingTouch(s: SeekBar) {}
        })
        auto.setOnCheckedChangeListener { _, on -> bar.isEnabled = !on; set(if (on) -1f else (bar.progress / 100f).coerceAtLeast(MIN)) }
        box.addView(bar, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = px(8) })
        box.addView(auto)

        // rotation: three clear states
        box.addView(TextView(act).apply { setText(R.string.display_rotation); textSize = 16f; setTextColor(Color.parseColor("#1F2A22")); setPadding(0, px(16), 0, 0) })
        val modes = listOf("auto" to R.string.display_rotation_auto, "portrait" to R.string.display_rotation_portrait, "landscape" to R.string.display_rotation_landscape)
        val group = RadioGroup(act).apply { orientation = RadioGroup.VERTICAL }
        val ids = modes.map { (mode, label) ->
            val b = RadioButton(act).apply { id = View.generateViewId(); setText(label); gravity = Gravity.START or Gravity.CENTER_VERTICAL; tag = mode }
            group.addView(b); b.id to mode
        }.toMap()
        group.check(ids.entries.first { it.value == Rotation.mode(act) }.key)
        group.setOnCheckedChangeListener { _, id -> ids[id]?.let { Rotation.set(act, it); onChanged() } }
        box.addView(group)

        dialog = AlertDialog.Builder(act).setTitle(R.string.display_title).setView(box)
            .setPositiveButton(R.string.display_close) { _, _ -> onChanged() }.create()
        dialog.setCanceledOnTouchOutside(true)
        dialog.setOnShowListener { dialog.window?.let { w -> w.attributes = w.attributes.apply { screenBrightness = toWindow(level(act)) } } }
        dialog.show()
    }
}
