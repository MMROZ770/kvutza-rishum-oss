package org.kvutza.rishum.signin

import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.text.InputType
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.kvutza.rishum.BuildConfig
import org.kvutza.rishum.MainActivity
import org.kvutza.rishum.Net
import org.kvutza.rishum.R
import org.kvutza.rishum.kiosk.Wifi
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * The tablet's own lock screen (round 11; round 16: no title, the personal code of any user allowed one). Everyone who has a
 * personal code, each a big button (with a search field when there are many); a tap asks for the code and signs in, also
 * offline. "כניסה עם קוד חד־פעמי" opens the site's own sign-in page (it opens offline too, and says so when a code is asked for).
 * Nothing behind it can be touched while it shows.
 * The yeshiva's emblem heads it (round 14), as on the site's sign-in page: above the title on a tall screen (portrait), and
 * smaller beside the title on a short one (landscape), so the names keep the room.
 * The phone edition (docs/decisions.md, "אפליקציית Play"): only "כניסה עם קוד חד־פעמי", at the bottom left; no Wi-Fi and no
 * display buttons (a phone has Android's own quick settings).
 */
class Gate(private val act: MainActivity) {
    private var view: FrameLayout? = null
    val showing get() = view?.parent != null

    private fun dp(v: Int) = (v * act.resources.displayMetrics.density).toInt()
    private val ink = Color.parseColor("#1F2A22")
    private val muted = Color.parseColor("#5E6A60")
    private val brand = Color.parseColor("#334237")

    fun show(root: FrameLayout) {
        val v = view ?: build().also { view = it }
        val fresh = v.parent == null
        // round 22 (APK 1.6.1): back from the site's sign-in page its keyboard goes at once; it stayed for a moment. Put away
        // while the page still holds the focus (Android then takes the request from its window), and again once the gate has it.
        hideKeyboard(root)
        fill(v)
        if (fresh) root.addView(v, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        v.bringToFront()
        // the sign-in page behind it may hold the focus (its email field): take it, and put the keyboard away
        v.isFocusableInTouchMode = true
        v.requestFocus()
        hideKeyboard(root)
        // round 22: the names start from the first one, whole (the list kept its old place, and the first name was cut)
        if (fresh) toTop()
        org.kvutza.rishum.Status.unlisten(statusListener); org.kvutza.rishum.Status.listen(statusListener)
        // round 13: the date and time stay current while the gate shows (a new minute, a new day)
        v.removeCallbacks(clock)
        v.postDelayed(clock, 30_000)
    }

    fun hide() { org.kvutza.rishum.Status.unlisten(statusListener); view?.let { it.removeCallbacks(clock); (it.parent as? ViewGroup)?.removeView(it) } }

    /**
     * The keyboard away now: the page's field gives up its focus (so the page does not call the keyboard back), the request goes
     * to the window that has the focus, and through the window's insets controller too (Android 11+ hides it at once that way).
     */
    private fun hideKeyboard(root: View) {
        if (org.kvutza.rishum.WebHost.ownPage.get()) org.kvutza.rishum.WebHost.js("try{var e=document.activeElement;if(e&&e.blur)e.blur()}catch(x){}")
        val token = (act.currentFocus ?: root).windowToken
        (act.getSystemService(android.content.Context.INPUT_METHOD_SERVICE) as? android.view.inputmethod.InputMethodManager)?.hideSoftInputFromWindow(token, 0)
        try { androidx.core.view.WindowCompat.getInsetsController(act.window, root).hide(androidx.core.view.WindowInsetsCompat.Type.ime()) } catch (_: Exception) { }
    }

    /** the list from its top; again when the screen grows as the keyboard goes (the first moments after the gate appears) */
    private var shownAt = 0L
    private fun toTop() {
        shownAt = android.os.SystemClock.uptimeMillis()
        scroll.scrollTo(0, 0)
        scroll.post { scroll.scrollTo(0, 0) }
    }
    private fun justShown() = android.os.SystemClock.uptimeMillis() - shownAt < 2_000

    private val clock: Runnable = object : Runnable {
        override fun run() {
            val v = view ?: return
            if (v.parent == null) return
            showDate(); showStatus()
            v.postDelayed(this, 30_000)
        }
    }

    /** the Hebrew date, as in the site's top bar ("יום שישי, י׳ כסלו"), and the time */
    private fun showDate() {
        date.text = "${org.kvutza.rishum.HebrewDate.short()} · ${SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date())}"
    }

    private lateinit var list: LinearLayout
    private lateinit var scroll: ScrollView
    private lateinit var date: TextView
    private lateinit var title: TextView
    private lateinit var header: LinearLayout
    private lateinit var heading: LinearLayout
    private lateinit var logo: ImageView
    private lateinit var deviceLine: TextView
    private lateinit var statusLine: TextView
    private lateinit var syncBar: android.widget.ProgressBar
    private lateinit var search: EditText
    private lateinit var column: LinearLayout
    private lateinit var footer: LinearLayout
    /** APK 1.6.2: the keyboard is up on a short screen: the header, the footer and the device line step aside (fitKeyboard) */
    private var compact = false

    private fun build(): FrameLayout {
        // the screen turns while the gate shows (the activity keeps its views): the header follows the new height
        val frame = object : FrameLayout(act) {
            override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
                super.onSizeChanged(w, h, oldw, oldh)
                if (h != oldh) post { arrangeHeader(h); fitKeyboard(h); if (justShown()) scroll.scrollTo(0, 0) }
            }
        }.apply {
            setBackgroundColor(Color.parseColor("#F4F1EA"))
            isClickable = true; isFocusable = true          // nothing behind it gets a touch
            elevation = dp(16).toFloat()
            layoutDirection = View.LAYOUT_DIRECTION_RTL
        }
        column = LinearLayout(act).apply { orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER_HORIZONTAL; setPadding(dp(20), dp(28), dp(20), dp(16)) }
        // the yeshiva's emblem, round as on the site (public/logo-160.png); decorative, as there (alt="")
        logo = ImageView(act).apply {
            setImageResource(R.drawable.gate_logo); scaleType = ImageView.ScaleType.FIT_CENTER
            background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(Color.WHITE) }
            outlineProvider = ViewOutlineProvider.BACKGROUND; clipToOutline = true
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        // round 16 (the user): no title ("מי רושם עכשיו" is gone: every user signs in here, not only registrars)
        title = TextView(act).apply { setText(R.string.gate_title); textSize = 26f; setTextColor(ink); setTypeface(typeface, Typeface.BOLD); visibility = View.GONE }
        date = TextView(act).apply { textSize = 15f; setTextColor(muted); setPadding(0, dp(4), 0, 0) }
        // round 15: online or not, and how many marks still wait to be sent, also here (after a registrar signs out)
        statusLine = TextView(act).apply { textSize = 14f; setPadding(0, dp(4), 0, 0); setTypeface(typeface, Typeface.BOLD) }
        // round 16: "מסנכרן… 87% הושלמו" with a bar under it while updates are being sent
        syncBar = android.widget.ProgressBar(act, null, android.R.attr.progressBarStyleHorizontal).apply { max = 100; visibility = View.GONE }
        heading = LinearLayout(act).apply { orientation = LinearLayout.VERTICAL; addView(title); addView(date); addView(statusLine); addView(syncBar, LinearLayout.LayoutParams(dp(220), dp(8)).apply { topMargin = dp(4) }) }
        header = LinearLayout(act).apply { gravity = Gravity.CENTER; setPadding(0, 0, 0, dp(16)); addView(logo); addView(heading) }
        column.addView(header, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        arrangeHeader(act.resources.displayMetrics.heightPixels)
        // round 16: a search field above the names when there are many
        search = EditText(act).apply {
            setHint(R.string.gate_search); isSingleLine = true; textSize = 17f; visibility = View.GONE
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            imeOptions = android.view.inputmethod.EditorInfo.IME_ACTION_SEARCH
            addTextChangedListener(object : android.text.TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
                override fun afterTextChanged(s: android.text.Editable?) { view?.let { fillList(); scroll.scrollTo(0, 0) } }
            })
        }
        column.addView(search, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(8) })
        list = LinearLayout(act).apply { orientation = LinearLayout.VERTICAL }
        scroll = ScrollView(act).apply { addView(list) }
        column.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        footer = LinearLayout(act).apply {
            orientation = LinearLayout.HORIZONTAL; setPadding(0, dp(12), 0, 0)
            gravity = if (BuildConfig.PHONE) Gravity.LEFT or Gravity.CENTER_VERTICAL else Gravity.CENTER
        }
        footer.addView(quiet(R.string.gate_other) { other() })
        if (!BuildConfig.PHONE) {
            footer.addView(quiet(R.string.kiosk_wifi) { Wifi.open(act) })
            // round 12: the screen turns with the tablet; this fixes portrait or landscape (Android's own switch is out of reach)
            // round 13: brightness and rotation (automatic / locked portrait / locked landscape); quick settings are out of reach
            footer.addView(Button(act, null, android.R.attr.borderlessButtonStyle).apply {
                text = displayText(); isAllCaps = false; textSize = 15f; setTextColor(brand)
                setOnClickListener { org.kvutza.rishum.kiosk.Display.open(act) { text = displayText() } }
            })
        }
        column.addView(footer)          // full width (a vertical column's default), so the phone's button sits at the left edge
        // round 15: which tablet this is, small at the bottom (the name given in the system's tablets screen)
        deviceLine = TextView(act).apply { textSize = 13f; setTextColor(muted); gravity = Gravity.CENTER; setPadding(0, dp(4), 0, 0) }
        column.addView(deviceLine, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        val maxW = dp(560)
        frame.addView(column, FrameLayout.LayoutParams(minOf(maxW, act.resources.displayMetrics.widthPixels), ViewGroup.LayoutParams.MATCH_PARENT, Gravity.CENTER_HORIZONTAL))
        return frame
    }

    /**
     * APK 1.6.2 (the phone test, Jelly Star 480x854): with the keyboard up for the search, only half a name showed under the emblem,
     * the date, the footer and the device line. While the keyboard is up and the room left is short, they step aside, the cards
     * are a little lower, and the names get the room; they come back when the keyboard goes.
     */
    private fun fitKeyboard(heightPx: Int) {
        val v = view ?: return
        val ime = androidx.core.view.ViewCompat.getRootWindowInsets(v)?.isVisible(androidx.core.view.WindowInsetsCompat.Type.ime())
            ?: search.hasFocus()
        val tight = ime && heightPx < dp(560)
        if (tight == compact) return
        compact = tight
        val shown = if (tight) View.GONE else View.VISIBLE
        header.visibility = shown
        footer.visibility = shown
        deviceLine.visibility = shown
        column.setPadding(dp(20), dp(if (tight) 8 else 28), dp(20), dp(if (tight) 4 else 16))
        fillList()
    }

    /** tall (portrait): the emblem above the title, centred; short (landscape): smaller, beside the title and the date */
    private fun arrangeHeader(heightPx: Int) {
        val tall = heightPx >= dp(720)
        header.orientation = if (tall) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL
        val size = dp(if (tall) 104 else 64)
        logo.layoutParams = LinearLayout.LayoutParams(size, size).apply { if (tall) bottomMargin = dp(12) else marginEnd = dp(16) }
        heading.gravity = if (tall) Gravity.CENTER_HORIZONTAL else Gravity.START
        title.gravity = if (tall) Gravity.CENTER else Gravity.START
        date.gravity = title.gravity
        statusLine.gravity = title.gravity
    }

    /**
     * Round 16: "מחובר · הכל מעודכן" only when the server itself answers (the page's live channel reports it in st.online; Android's
     * own network state only takes it down at once). "מסנכרן… 87% הושלמו" with a bar while sending, and offline with or without
     * updates waiting (no count). Updates relayed from another tablet count as waiting too.
     */
    private fun showStatus(st: org.kvutza.rishum.SyncStatus = org.kvutza.rishum.Status.current) {
        if (!::statusLine.isInitialized) return
        val online = Net.online && st.online
        val pct = if (st.total > 0) ((st.done * 100) / st.total).coerceIn(0, 100) else 0
        val (text, color) = when {
            !online && st.waiting > 0 -> act.getString(R.string.gate_status_offline_waiting) to Color.parseColor("#9A5B00")
            !online -> act.getString(R.string.gate_status_offline) to Color.parseColor("#9A5B00")
            st.waiting > 0 -> act.getString(R.string.gate_status_sending, pct) to brand
            else -> act.getString(R.string.gate_status_ok) to Color.parseColor("#24583A")
        }
        statusLine.text = "● $text"
        statusLine.setTextColor(color)
        syncBar.visibility = if (online && st.waiting > 0) View.VISIBLE else View.GONE
        syncBar.progress = pct
    }
    private val statusListener: (org.kvutza.rishum.SyncStatus) -> Unit = { st -> org.kvutza.rishum.Main.post { showStatus(st) } }

    private fun displayText() = act.getString(R.string.gate_display, org.kvutza.rishum.kiosk.Rotation.label(act))

    private fun quiet(text: Int, onClick: () -> Unit) = Button(act, null, android.R.attr.borderlessButtonStyle).apply {
        setText(text); isAllCaps = false; textSize = 15f; setTextColor(brand); setOnClickListener { onClick() }
    }

    private fun fill(v: FrameLayout) {
        showDate(); showStatus()
        val label = org.kvutza.rishum.Prefs.of(act).getString("deviceLabel", "")?.trim().orEmpty()
        val known = !org.kvutza.rishum.Prefs.of(act).getString("deviceId", "").isNullOrEmpty()
        deviceLine.text = if (known && label.isNotEmpty()) act.getString(R.string.gate_device, label) else act.getString(R.string.gate_device_none)
        search.setText("")
        search.visibility = if (Logins.all(act).size > 8) View.VISIBLE else View.GONE
        fillList()
    }

    /** the names, filtered by the search field (any word of the name starting with what was typed, or containing it) */
    private fun fillList() {
        list.removeAllViews()
        val all = Logins.sorted(Logins.all(act))         // round 22: Hebrew alphabetical order, by the full name; the search keeps it
        val q = if (search.visibility == View.VISIBLE) search.text.toString().trim() else ""
        val logins = if (q.isEmpty()) all else all.filter { it.name.contains(q, ignoreCase = true) }
        for (l in logins) list.addView(card(l))
        if (all.isEmpty()) list.addView(TextView(act).apply { setText(R.string.gate_none); setTextColor(muted); gravity = Gravity.CENTER; textSize = 16f })
        else if (logins.isEmpty()) list.addView(TextView(act).apply { setText(R.string.gate_no_match); setTextColor(muted); gravity = Gravity.CENTER; textSize = 16f })
    }

    private fun card(l: SavedLogin): View {
        val ready = l.code != null
        return LinearLayout(act).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(if (compact) 56 else 72)          // APK 1.6.2: lower while the keyboard is up (fitKeyboard)
            setPadding(dp(16), dp(if (compact) 6 else 12), dp(16), dp(if (compact) 6 else 12))
            background = GradientDrawable().apply { setColor(Color.WHITE); cornerRadius = dp(14).toFloat(); setStroke(dp(1), Color.parseColor("#D9D3C4")) }
            addView(TextView(act).apply {
                text = l.name.split(' ').mapNotNull { w -> w.firstOrNull { it.isLetter() } }.take(2).joinToString("")
                textSize = 18f; setTextColor(Color.WHITE); gravity = Gravity.CENTER; setTypeface(typeface, Typeface.BOLD)
                background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(brand) }
            }, LinearLayout.LayoutParams(dp(if (compact) 40 else 48), dp(if (compact) 40 else 48)).apply { marginEnd = dp(14) })
            addView(LinearLayout(act).apply {
                orientation = LinearLayout.VERTICAL
                addView(TextView(act).apply { text = l.name; textSize = 19f; setTextColor(ink); setTypeface(typeface, Typeface.BOLD) })
                if (!ready) addView(TextView(act).apply { setText(R.string.gate_needs_net); textSize = 14f; setTextColor(muted) })
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            val ripple = TypedValue().also { act.theme.resolveAttribute(android.R.attr.selectableItemBackground, it, true) }
            foreground = act.getDrawable(ripple.resourceId)
            isClickable = true
            setOnClickListener { unlock(l) }
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(if (compact) 6 else 10) }
        }
    }

    private fun unlock(l0: SavedLogin) {
        val l = Logins.byId(act, l0.id) ?: run { fill(view!!); return }
        if (l.blockedUntil > System.currentTimeMillis()) { Signin.message(act, act.getString(R.string.signin_blocked)); return }
        if (l.code == null) { Signin.message(act, act.getString(R.string.gate_needs_net_long)); return }
        code(l) { Signin.activate(act, l); act.hideGate() }
    }

    /** the personal code (4 to 12 digits), checked here against the server's hash (also offline): signin/CodeDialog.kt */
    private fun code(l: SavedLogin, onOk: () -> Unit) =
        CodeDialog.show(act, l, onWrong = { Signin.message(act, Signin.failed(act, l)); fill(view!!) }, onOk = onOk)

    /**
     * "כניסה עם קוד חד־פעמי": the site's sign-in page (round 16: it opens offline too; asking for a code there says the device is
     * not connected). On that page "כניסה עם קוד אישי" comes back here.
     */
    private fun other() {
        Signin.newSignIn(act)
        act.hideGate()
    }
}
