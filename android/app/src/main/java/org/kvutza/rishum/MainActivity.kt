package org.kvutza.rishum

import android.Manifest
import android.app.ActivityManager
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.kvutza.rishum.kiosk.Kiosk
import org.kvutza.rishum.kiosk.Wifi
import org.kvutza.rishum.signin.Gate
import org.kvutza.rishum.signin.Signin
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** The screen: the site in the WebView. In a kiosk tablet also the home screen, in lock task mode. */
class MainActivity : ComponentActivity() {
    private lateinit var root: FrameLayout
    private lateinit var banner: LinearLayout
    private lateinit var bannerText: TextView
    private lateinit var webContainer: FrameLayout

    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var cameraFile: File? = null
    private val pickFile = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        Kiosk.allowHelpers(this, false)
        val cb = fileCallback ?: return@registerForActivityResult
        fileCallback = null
        val photo = cameraFile?.takeIf { it.exists() && it.length() > 0 }
        cameraFile = null
        val uris: Array<Uri>? = when {
            r.resultCode != RESULT_OK -> null
            photo != null && r.data?.data == null && r.data?.clipData == null -> arrayOf(FileProvider.getUriForFile(this, "$packageName.files", photo))
            r.data?.clipData != null -> r.data!!.clipData!!.let { c -> Array(c.itemCount) { c.getItemAt(it).uri } }
            else -> WebChromeClient.FileChooserParams.parseResult(r.resultCode, r.data)
        }
        cb.onReceiveValue(uris)
    }
    private val askNotifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) { StatusService.startIfNeeded(this) }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(statusBarStyle = SystemBarStyle.light(Color.parseColor("#FFFDF8"), Color.BLACK),
            navigationBarStyle = SystemBarStyle.light(Color.parseColor("#FFFDF8"), Color.BLACK))
        super.onCreate(savedInstanceState)
        buildViews()
        if (BuildConfig.DEBUG) intent.getStringExtra("server")?.let { Prefs.of(this).edit().putString("server", it.trimEnd('/')).apply() }
        // a kiosk tablet may open the screen twice (as the app, then as the home screen): one screen, the newest, keeps the page
        val previous = WebHost.currentActivity()
        WebHost.attach(this, webContainer)
        if (previous != null && previous !== this) previous.finish()
        if (BuildConfig.DEBUG && intent.hasExtra("server")) WebHost.reload(this)
        handleLink(intent)
        // round 11: the tablet has registrars and none is signed in now (or the last one idled out): "who is registering now?"
        // A new start of the app's process: on a tablet (shared) it signs out and shows the code screen (round 12: a restart must
        // not open as the last one in); on a phone (personal, round 22) whoever was in stays in (Signin.onAppStart)
        Signin.onAppStart(this)
        // round 22 (APK 1.6.1): a second screen of the app in the same process (the home screen opened again after an install or
        // update) gets the code screen too when nobody is in; here in onCreate, before the page is ever drawn on it (no flash)
        showGateIfNobodyIn()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (gate?.showing == true) {                          // the gate is the lock: back does nothing there
                    if (BuildConfig.PHONE) moveTaskToBack(true)       // (on a phone: it leaves the app, as anywhere else)
                    return
                }
                if (Signin.nobodyIn(this@MainActivity)) { showGate(); return }   // "staff sign-in" by mistake: back to the names
                // APK 1.6.2: what is open in the page closes first (the side menu, the search, a dialog: rishumApp.back); before,
                // back left the app with the side menu open, and went back in the history behind an open search
                WebHost.back { closed ->
                    if (closed || isFinishing) return@back
                    if (WebHost.goBack()) return@back
                    if (Kiosk.isLocked(this@MainActivity)) return@back      // a locked tablet has nowhere to go back to
                    moveTaskToBack(true)                                     // the page keeps running (and sending) in the background
                }
            }
        })

        if (Build.VERSION.SDK_INT >= 33 && !Kiosk.isOwner(this) &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    private fun buildViews() {
        root = FrameLayout(this).apply { setBackgroundColor(Color.parseColor("#FFFDF8")) }
        val column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        // The orange banner of a released tablet: the text on one line, the buttons under it in a row that scrolls sideways
        // when it does not fit (a phone 240dp wide squeezed the text into a tall column and cut the last button off)
        banner = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundResource(R.drawable.banner_bg)
            layoutDirection = View.LAYOUT_DIRECTION_RTL
            setPadding(dp(12), dp(6), dp(12), dp(2))
            visibility = View.GONE
        }
        bannerText = TextView(this).apply { setTextColor(Color.WHITE); textSize = 15f; maxLines = 2 }
        banner.addView(bannerText, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        val buttons = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; layoutDirection = View.LAYOUT_DIRECTION_RTL }
        buttons.addView(bannerButton(R.string.kiosk_settings) { openSettings(Settings.ACTION_SETTINGS) })
        buttons.addView(bannerButton(R.string.kiosk_wifi) { Wifi.open(this) })
        buttons.addView(bannerButton(R.string.kiosk_lock_now) { Kiosk.relockNow(this) })
        buttons.addView(bannerButton(R.string.kiosk_remove) { confirmRemoveOwner() })
        banner.addView(android.widget.HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            layoutDirection = View.LAYOUT_DIRECTION_RTL
            addView(buttons)
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        webContainer = FrameLayout(this)
        column.addView(banner, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        column.addView(webContainer, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        root.addView(column)
        setContentView(root)
        // edge to edge (Android 15+): keep the page clear of the status bar, the navigation bar, a camera cutout and the keyboard
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
    }

    private fun bannerButton(text: Int, onClick: () -> Unit) = Button(this, null, android.R.attr.borderlessButtonStyle).apply {
        setText(text); setTextColor(Color.WHITE); isAllCaps = false; textSize = 14f
        minWidth = 0; minimumWidth = 0; setPadding(dp(10), 0, dp(10), 0)
        setOnClickListener { onClick() }
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (BuildConfig.DEBUG && intent.hasExtra("server")) {
            Prefs.of(this).edit().putString("server", intent.getStringExtra("server")!!.trimEnd('/')).apply()
            WebHost.reload(this)
            return
        }
        handleLink(intent)
        showGateIfNobodyIn()          // round 22: the same for the home screen opened again on this screen
    }

    /** rishum:/register and the like (shortcuts, widgets, the notification): open that screen of the site */
    private fun handleLink(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme != "rishum") return
        val path = (data.path ?: "/") + (data.query?.let { "?$it" } ?: "")
        WebHost.open(this, path)
    }

    // ===== "who is registering now?" (signin/Gate.kt) =====

    private var gate: Gate? = null
    // under the orange banner of a released tablet, so an admin can still reach "Settings", "Wi-Fi" and "Lock now"
    fun showGate() { if (Signin.enabled(this)) (gate ?: Gate(this).also { gate = it }).show(webContainer) }
    fun hideGate() { gate?.hide() }
    fun refreshGate() { if (gate?.showing == true) gate?.show(webContainer) }
    /** round 22: the code screen when nobody is in and there are accounts with a code (Signin.gateOnNewScreen); nobody is signed out */
    private fun showGateIfNobodyIn() { if (gate?.showing != true && Signin.gateOnNewScreen(this)) showGate() }
    private val idleCheck = object : Runnable {
        override fun run() {
            if (gate?.showing != true && Signin.idleExpired(this@MainActivity)) Signin.lockDown(this@MainActivity)
            Main.later(30_000, this)
        }
    }

    override fun onStart() {
        super.onStart()
        visible = true
    }

    override fun onStop() {
        visible = false
        // APK 1.7.0, the phone: the app leaves the screen while it carries others' marks after a window: its service moves from
        // connectedDevice to dataSync now, while Android still allows the change (a few seconds after the app was in front); if it
        // refuses, the same rule as everywhere (ServiceTypeRule.afterRefusal)
        if (BuildConfig.PHONE) StatusService.refresh(this, exempt = true)
        Signin.onLeave(this)          // round 22: the phone keeps the last touch across a restart (a tablet: nothing)
        super.onStop()
    }

    override fun onPause() {
        super.onPause()
        Main.handler.removeCallbacks(idleCheck)
        Wifi.closeSecrets()           // round 22: a Wi-Fi password shown from "פרטים" closes when the app leaves the screen (or it goes off)
        // the phone edition: leaving the app with marks waiting starts the service now, while Android still allows it
        if (BuildConfig.PHONE) StatusService.startIfNeeded(this, now = true)
    }

    override fun onResume() {
        super.onResume()
        // round 22: the phone checks the idle time now, before a touch can move it (a tablet: no change)
        if (gate?.showing != true) Signin.idleOnResume(this)
        Main.handler.removeCallbacks(idleCheck)
        Main.later(30_000, idleCheck)
        Kiosk.checkExpiry(this)
        Kiosk.apply(this)
        org.kvutza.rishum.kiosk.Rotation.apply(this)      // round 12: a managed tablet turns with the sensor (kiosk/Rotation.kt)
        org.kvutza.rishum.kiosk.Display.apply(this)       // round 13: the brightness chosen in the display window
        onKioskChanged()
        StatusService.startIfNeeded(this)
        // APK 1.7.0, the phone: a service that runs takes the type the mesh wants now, while the app is in front (Android allows the
        // change here), not at the minute's check
        if (BuildConfig.PHONE) StatusService.refresh(this, exempt = true)
        // APK 1.7.0: the phone reports when more than 5 minutes passed since its last report, and shows a revoked phone's wipe
        // message until "הבנתי" (src/phone/.../Edition.kt); a tablet: nothing
        Edition.onResume(this)
    }

    override fun onDestroy() {
        Edition.onDestroy(this)       // APK 1.7.0: the phone's wipe message window goes with this screen (the next one shows it again)
        WebHost.detach(this)
        super.onDestroy()
    }

    companion object {
        /** the screen is shown (started): the phone edition may start its service only then (StatusService.startIfNeeded) */
        @Volatile var visible = false
            private set
    }

    // ===== kiosk =====

    private fun inLockTask() = getSystemService(ActivityManager::class.java).lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE

    /** Called when the lock state may have changed (policies applied, released, locked again) */
    fun onKioskChanged() {
        val locked = Kiosk.isLocked(this)
        if (locked && !inLockTask()) try { startLockTask() } catch (_: Exception) { }
        if (!locked && inLockTask()) try { stopLockTask() } catch (_: Exception) { }
        val released = Kiosk.isOwner(this) && Kiosk.isReleased(this)
        banner.visibility = if (released) View.VISIBLE else View.GONE
        if (released) bannerText.text = getString(R.string.kiosk_released_until, SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(Kiosk.releasedUntil(this))))
    }

    private fun openSettings(action: String) {
        try { startActivity(Intent(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: Exception) { }
    }

    private fun confirmRemoveOwner() {
        AlertDialog.Builder(this).setTitle(R.string.kiosk_remove).setMessage(R.string.kiosk_remove_confirm)
            .setPositiveButton(R.string.yes_continue) { _, _ -> Kiosk.removeOwner(this) }
            .setNegativeButton(R.string.cancel, null).show()
    }

    // 5 presses on volume down within 4 seconds: the local release code (for a locked tablet without a connection)
    private val volumePresses = ArrayDeque<Long>()

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode == KeyEvent.KEYCODE_VOLUME_DOWN && event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0 && Kiosk.isLocked(this)) {
            val now = System.currentTimeMillis()
            volumePresses.addLast(now)
            while (volumePresses.isNotEmpty() && now - volumePresses.first() > 4_000) volumePresses.removeFirst()
            if (volumePresses.size >= 5) { volumePresses.clear(); askPin() }
        }
        return super.dispatchKeyEvent(event)
    }

    // the release-code dialog also offers Wi-Fi, which needs no code (a registrar who looks for a way to connect finds it here too)
    private fun askPin() {
        if (!Kiosk.hasPin(this)) {
            AlertDialog.Builder(this).setTitle(R.string.kiosk_pin_title).setMessage(R.string.kiosk_pin_none).setPositiveButton(android.R.string.ok, null)
                .setNeutralButton(R.string.offline_wifi) { _, _ -> Wifi.open(this) }.show()
            return
        }
        val input = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            hint = getString(R.string.kiosk_pin_hint)
            gravity = Gravity.CENTER
        }
        val box = FrameLayout(this).apply { setPadding(dp(24), dp(8), dp(24), 0); addView(input) }
        AlertDialog.Builder(this).setTitle(R.string.kiosk_pin_title).setView(box)
            .setPositiveButton(R.string.kiosk_release) { _, _ ->
                val ok = Kiosk.tryPin(this, input.text.toString().trim())
                Toast.makeText(this, if (ok == true) R.string.kiosk_pin_ok else R.string.kiosk_pin_wrong, Toast.LENGTH_LONG).show()
            }
            .setNegativeButton(R.string.cancel, null)
            .setNeutralButton(R.string.offline_wifi) { _, _ -> Wifi.open(this) }.show()
    }

    /** the last touch on the screen: an update waits until no one has used the tablet for a while (kiosk/Updater.kt) */
    override fun dispatchTouchEvent(ev: android.view.MotionEvent): Boolean {
        Main.lastTouch = System.currentTimeMillis()
        return super.dispatchTouchEvent(ev)
    }

    // ===== file upload (and a photo from the camera, when the field takes images) =====

    fun chooseFile(callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams): Boolean {
        fileCallback?.onReceiveValue(null)
        fileCallback = callback
        val pick = try { params.createIntent() } catch (_: Exception) { Intent(Intent.ACTION_GET_CONTENT).setType("*/*") }
        if (params.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        val extra = mutableListOf<Intent>()
        val images = params.acceptTypes.any { it.isBlank() || it.startsWith("image/") || it in listOf(".jpg", ".jpeg", ".png", ".webp") }
        if (images) {
            val dir = File(cacheDir, "camera").apply { mkdirs() }
            val file = File(dir, "photo-${System.currentTimeMillis()}.jpg")
            cameraFile = file
            val out = FileProvider.getUriForFile(this, "$packageName.files", file)
            val cam = Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, out)
                .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            if (cam.resolveActivity(packageManager) != null) extra += cam
        }
        val chooser = Intent.createChooser(pick, getString(R.string.choose_file)).putExtra(Intent.EXTRA_INITIAL_INTENTS, extra.toTypedArray())
        Kiosk.allowHelpers(this, true)       // round 12: the camera and the file picker only while this upload is open
        return try { pickFile.launch(chooser); true } catch (_: Exception) { fileCallback = null; cameraFile = null; Kiosk.allowHelpers(this, false); false }
    }
}
