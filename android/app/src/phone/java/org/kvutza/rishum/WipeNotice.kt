package org.kvutza.rishum

import android.app.AlertDialog
import android.content.Context
import java.lang.ref.WeakReference

/**
 * APK 1.7.0 (the S24 test): the message that a revoked phone deleted its data (Revoked.kt, the strings revoked_wiped*). A Samsung
 * toast shows two lines, and the text after "אפשר ל…" was cut. Now it is a window of the app with the whole text and one button,
 * "הבנתי", and it stays until that button: the text is kept (Prefs, WipeNoticeRule) until then, so a wipe in the background (the
 * report job) shows it when the app comes to the screen, and a window closed with its screen comes back on the next one.
 * The wording did not change. The tablet keeps its toast (src/tablet/.../Edition.kt).
 */
object WipeNotice {
    private const val KEY = "wipeNotice"
    private var shown: WeakReference<AlertDialog>? = null
    private var shownOn: WeakReference<MainActivity>? = null

    /** main thread: kept until "הבנתי", and shown now when the app has a screen */
    fun post(ctx: Context, text: String) {
        val app = ctx.applicationContext
        Prefs.of(app).edit().putString(KEY, text).commit()
        WebHost.currentActivity()?.let { showIfPending(it) }
    }

    /** main thread (Edition.onResume, and post): the message kept, when this screen does not show it already */
    fun showIfPending(act: MainActivity) {
        if (act.isFinishing || act.isDestroyed) return
        val showingHere = shown?.get()?.isShowing == true && shownOn?.get() === act
        val text = WipeNoticeRule.toShow(Prefs.of(act).getString(KEY, null), showingHere) ?: return
        val d = AlertDialog.Builder(act)
            .setMessage(text)
            .setCancelable(false)           // only "הבנתי" closes it (not "back", not a touch outside)
            .setPositiveButton(R.string.wipe_notice_ok) { _, _ -> Prefs.of(act).edit().remove(KEY).apply() }
            .create()
        d.setCanceledOnTouchOutside(false)
        shown = WeakReference(d)
        shownOn = WeakReference(act)
        try { d.show() } catch (_: Exception) { shown = null; shownOn = null }     // the screen went meanwhile: the next one shows it
    }

    /**
     * APK 1.7.0 (review), main thread (MainActivity.onDestroy, through Edition.onDestroy): the window of a screen that goes is closed
     * with it (no WindowLeaked). The text stays kept, so the next screen shows it again, until "הבנתי".
     */
    fun closeFor(act: MainActivity) {
        if (shownOn?.get() !== act) return
        try { shown?.get()?.dismiss() } catch (_: Exception) { }
        shown = null
        shownOn = null
    }
}

/** APK 1.7.0: when the wipe message is shown (WipeNotice). Pure (JVM tests). */
internal object WipeNoticeRule {
    /** the text to show now: the one kept (until "הבנתי"), unless this screen shows it already; null for nothing */
    fun toShow(kept: String?, showingHere: Boolean): String? = kept?.takeIf { it.isNotBlank() && !showingHere }
}
