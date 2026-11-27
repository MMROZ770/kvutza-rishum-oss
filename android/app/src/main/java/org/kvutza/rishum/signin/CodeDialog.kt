package org.kvutza.rishum.signin

import android.app.Activity
import android.app.AlertDialog
import android.text.InputType
import android.view.Gravity
import android.view.KeyEvent
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.FrameLayout
import org.kvutza.rishum.R

/**
 * The personal code (4 to 12 digits), checked here against the server's hash, also offline (Logins.check).
 * Used by the code screen (Gate.kt) to sign in, and (round 22, APK 1.6.1) by "פרטים" in the Wi-Fi picker to show a password.
 * A wrong code counts toward the same block as on the code screen (Signin.failed).
 */
internal object CodeDialog {
    private fun dp(act: Activity, v: Int) = (v * act.resources.displayMetrics.density).toInt()

    /** the code of this person; onOk with the right one, onWrong after a wrong one (the dialog is closed by then) */
    fun show(act: Activity, l: SavedLogin, message: String? = null, onWrong: () -> Unit, onOk: () -> Unit) {
        val field = EditText(act).apply {
            isSingleLine = true          // before the input type: setSingleLine replaces the hiding of a password field
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            imeOptions = EditorInfo.IME_ACTION_DONE or EditorInfo.IME_FLAG_NO_EXTRACT_UI
            setHint(R.string.gate_code_enter)
            gravity = Gravity.CENTER; textSize = 24f
            filters = arrayOf(android.text.InputFilter.LengthFilter(12))
        }
        val box = FrameLayout(act).apply { setPadding(dp(act, 24), dp(act, 8), dp(act, 24), 0); addView(field) }
        val d = AlertDialog.Builder(act).setTitle(l.name).apply { message?.let { setMessage(it) } }.setView(box)
            .setPositiveButton(R.string.gate_enter, null).setNegativeButton(R.string.cancel, null).create()
        d.setCanceledOnTouchOutside(false)
        d.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE)
        // round 16 (the user): the keyboard's arrow / "done" / enter key signs in, once (not again on the key's release)
        var submitted = false
        val submit = { if (!submitted && field.text.isNotEmpty()) { d.getButton(AlertDialog.BUTTON_POSITIVE)?.performClick() } }
        field.setOnEditorActionListener { _, actionId, event ->
            val enterUp = event?.keyCode == KeyEvent.KEYCODE_ENTER && event.action == KeyEvent.ACTION_UP
            val enterDown = event?.keyCode == KeyEvent.KEYCODE_ENTER && event.action == KeyEvent.ACTION_DOWN
            if (enterDown) return@setOnEditorActionListener true                         // wait for the release
            if (actionId != EditorInfo.IME_NULL || enterUp) submit()
            true
        }
        field.setOnKeyListener { _, keyCode, event ->
            val enter = keyCode == KeyEvent.KEYCODE_ENTER || keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER
            if (enter && event.action == KeyEvent.ACTION_UP) { submit(); true } else enter
        }
        d.setOnShowListener {
            field.requestFocus()
            d.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val value = field.text.toString()
                if (value.isEmpty() || submitted) return@setOnClickListener
                submitted = true
                val fresh = Logins.byId(act, l.id)
                if (fresh != null && Logins.check(fresh.code, value)) { d.dismiss(); onOk() }
                else { submitted = false; field.setText(""); d.dismiss(); onWrong() }
            }
        }
        d.show()
    }

    /**
     * Round 22: who is asking (a name from this tablet's code screen), then that person's code. onOk with the person.
     * Nobody with a code on the tablet: a message (none), and nothing more. Used by "פרטים" and by "החלפת סיסמה" in the Wi-Fi picker.
     */
    fun whoThenCode(act: Activity, message: String, who: Int = R.string.wifi_details_who, none: Int = R.string.wifi_details_no_codes,
                    onOk: (SavedLogin) -> Unit) {
        val people = Logins.sorted(Logins.all(act).filter { it.code != null })
        if (people.isEmpty()) { Signin.message(act, act.getString(none)); return }
        val ask = { l: SavedLogin ->
            val now = Logins.byId(act, l.id)
            when {
                now == null -> Unit
                now.blockedUntil > System.currentTimeMillis() -> Signin.message(act, act.getString(R.string.signin_blocked))
                else -> show(act, now, message, onWrong = { Signin.message(act, Signin.failed(act, now)) }) {
                    // his right code resets his wrong ones, as on the code screen
                    Logins.update(act, now.id) { it.fails = 0; it.blockedUntil = 0 }
                    onOk(now)
                }
            }
        }
        if (people.size == 1) { ask(people[0]); return }
        AlertDialog.Builder(act).setTitle(who)
            .setItems(people.map { it.name }.toTypedArray()) { _, i -> ask(people[i]) }
            .setNegativeButton(R.string.cancel, null).show()
    }
}
