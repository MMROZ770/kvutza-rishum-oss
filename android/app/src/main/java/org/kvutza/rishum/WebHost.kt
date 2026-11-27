package org.kvutza.rishum

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.MutableContextWrapper
import android.graphics.Bitmap
import android.net.Uri
import android.os.Message
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import org.kvutza.rishum.kiosk.Kiosk
import java.lang.ref.WeakReference
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The one WebView with the site. It belongs to the process, not to the screen: when the screen closes the page keeps running
 * (its timers and its queue), and the service can ask it to send. If the process started without a screen (after a reboot,
 * from the network callback), the page is loaded without being shown, only so that its queue goes out.
 */
@SuppressLint("StaticFieldLeak")
object WebHost {
    private var webView: WebView? = null
    private var wrapper: MutableContextWrapper? = null
    private var activity: WeakReference<MainActivity>? = null
    private var showingOffline = false
    /** true while the page shown is the site itself (the bridge answers only then) */
    val ownPage = AtomicBoolean(false)

    val alive: Boolean get() = webView != null

    fun attach(act: MainActivity, container: ViewGroup): WebView {
        activity = WeakReference(act)
        val wv = webView ?: create(act).also { it.loadUrl(Config.baseUrl(act) + "/") }
        wrapper?.baseContext = act
        (wv.parent as? ViewGroup)?.removeView(wv)
        container.addView(wv, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        return wv
    }

    fun detach(act: MainActivity) {
        if (activity?.get() !== act) return
        activity = null
        val wv = webView ?: return
        (wv.parent as? ViewGroup)?.removeView(wv)
        wrapper?.baseContext = act.applicationContext
    }

    fun currentActivity(): MainActivity? = activity?.get()

    /** APK 1.7.0: the WebView itself, for printing the page (Printing.printPage) */
    fun view(): WebView? = webView

    /** Loads a screen of the site by its path (shortcuts, widgets, the notification). */
    fun open(ctx: Context, path: String) {
        val url = Config.baseUrl(ctx) + (if (path.startsWith("/")) path else "/$path")
        val wv = webView ?: create(ctx).also { it.loadUrl(url); return }
        // the site routes inside the page: a same-site path change does not reload it (and keeps an open queue running)
        val js = "(function(){try{if(!window.rishumApp)return 0;if(location.pathname+location.search===${quote(path)})return 2;history.pushState(null,'',${quote(path)});dispatchEvent(new PopStateEvent('popstate'));return 1}catch(e){return 0}})()"
        wv.evaluateJavascript(js) { r -> if (r != "1" && r != "2") wv.loadUrl(url) }
    }

    fun network(ctx: Context, online: Boolean) {
        val wv = webView ?: return
        wv.setNetworkAvailable(online)
        if (online && showingOffline) { showingOffline = false; wv.loadUrl(Config.baseUrl(ctx) + "/"); return }
        js("window.rishumApp&&window.rishumApp.network($online)")
    }

    /** Asks the page to send its queue now. With loadIfMissing, a page that is not loaded at all is loaded (it sends when it starts). */
    fun sync(ctx: Context, loadIfMissing: Boolean = false) = Main.post {
        if (webView == null) { if (loadIfMissing) create(ctx.applicationContext).loadUrl(Config.baseUrl(ctx) + "/"); return@post }
        js("window.rishumApp&&window.rishumApp.sync()")
    }

    fun reload(ctx: Context) = Main.post { webView?.loadUrl(Config.baseUrl(ctx) + "/") }

    fun js(code: String) = Main.post { webView?.evaluateJavascript(code, null) }

    /**
     * APK 1.6.2: "back" asks the page first (public/native.mjs, closeTopLayer): true when it closed what was open on top (the
     * side menu, the search, a dialog, the assistant). false (nothing open, not the site, an older page without it, or no answer
     * within a moment): the caller goes back in the history, or leaves.
     */
    fun back(then: (Boolean) -> Unit) {
        val wv = webView
        if (wv == null || !ownPage.get()) { then(false); return }
        val once = AtomicBoolean(false)
        val answer = { closed: Boolean -> if (once.compareAndSet(false, true)) then(closed) }
        Main.later(1_000) { answer(false) }          // a page that does not answer (busy, or gone) must not swallow "back"
        wv.evaluateJavascript("(function(){try{return !!(window.rishumApp&&window.rishumApp.back&&window.rishumApp.back())}catch(e){return false}})()") { r -> answer(r == "true") }
    }

    /**
     * APK 1.6.2: the device was revoked (Revoked.kt): the page's data goes. The page is put away first (about:blank lets go of its
     * IndexedDB), then every storage of the WebView (IndexedDB with the device key and the queue, localStorage, the service worker
     * and its caches: WebStorage.deleteAllData), the HTTP cache and the cookies; then the site opens fresh, at its sign-in, and
     * the history before it is forgotten ("back" does not lead to the blank page).
     * onDone(cookiesGone): once the storages were asked to go and the cookie manager answered (true), or did not within 10 seconds
     * or could not be had (false: a WebView being updated throws), before the site opens again. Revoked marks the wipe as done only
     * with true (or on its last try). The site opens again either way: never a blank page left.
     */
    fun wipe(ctx: Context, onDone: (cookiesGone: Boolean) -> Unit = {}) = Main.post {
        val app = ctx.applicationContext
        val once = AtomicBoolean(false)
        val over = { cookiesGone: Boolean ->
            if (once.compareAndSet(false, true)) {
                try { onDone(cookiesGone) } catch (_: Exception) { }
                Main.later(500) { webView?.let { forgetHistory = true; it.loadUrl(Config.baseUrl(app) + "/") } }
            }
        }
        try { webView?.loadUrl("about:blank") } catch (_: Exception) { }
        Main.later(300) {
            try { WebStorage.getInstance().deleteAllData() } catch (_: Exception) { }
            try {
                val v = webView
                if (v != null) { v.clearCache(true); v.clearFormData() }
                else WebView(app).apply { clearCache(true); destroy() }     // the cache belongs to the app, not to one WebView
            } catch (_: Exception) { }
            Main.later(10_000) { over(false) }              // a cookie manager that never answers must not leave the page blank
            try {
                val cm = CookieManager.getInstance()
                cm.removeAllCookies { try { cm.flush() } catch (_: Exception) { }; over(true) }
            } catch (_: Exception) { over(false) }          // no cookie manager now (a WebView being updated): Revoked tries again
        }
    }
    @Volatile private var forgetHistory = false

    fun goBack(): Boolean {
        val wv = webView ?: return false
        if (!wv.canGoBack()) return false
        wv.goBack()
        return true
    }

    private fun quote(s: String) = org.json.JSONObject.quote(s)

    @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
    private fun create(ctx: Context): WebView {
        val app = ctx.applicationContext
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG || Prefs.of(ctx).getBoolean("qaWebDebug", false))   // QA_WEB_DEBUG (adb only)
        val w = MutableContextWrapper(ctx)
        val wv = WebView(w)
        wrapper = w
        webView = wv
        with(wv.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = false
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            textZoom = 100
            mediaPlaybackRequiresUserGesture = true
            setGeolocationEnabled(false)
            userAgentString = "$userAgentString RishumAndroid/${Config.versionName(app)}"
        }
        Edition.configureWebView(wv.settings)        // the phone edition: passkeys on the sign-in page (src/phone/.../Edition.kt)
        Downloads.purgeOld(app)                      // APK 1.7.0: a locked tablet's PDF copies left for more than an hour
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(wv, false)
        wv.setNetworkAvailable(Net.online)
        // APK 1.7.0: the phone's bridge adds the Bluetooth mesh (PhoneBridge, src/phone); the tablet's is Bridge, as before
        wv.addJavascriptInterface(Edition.bridge(app), "RishumNative")
        wv.setDownloadListener { url, userAgent, disposition, mime, _ -> Downloads.fromWebView(app, url, userAgent, disposition, mime) }
        wv.webViewClient = Client(app)
        wv.webChromeClient = Chrome(app)
        return wv
    }

    /** Links: the site stays inside; everything else opens outside the app (and not at all in a locked tablet). */
    fun openOutside(ctx: Context, uri: Uri) {
        if (Kiosk.isLocked(ctx)) { Toast.makeText(ctx, R.string.blocked_in_kiosk, Toast.LENGTH_SHORT).show(); return }
        try { (currentActivity() ?: ctx).startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        catch (_: ActivityNotFoundException) { }
    }

    private class Client(val app: Context) : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val uri = request.url
            if (Config.isOwn(app, uri)) return false
            // the offline page's Wi-Fi button (it is not the site, so it has no bridge): opens the network picker only
            if (uri.scheme == "rishum-native" && uri.schemeSpecificPart == "wifi") { currentActivity()?.let { org.kvutza.rishum.kiosk.Wifi.open(it) }; return true }
            if (uri.scheme == "blob" || uri.scheme == "data" || uri.scheme == "about") return false
            openOutside(app, uri)
            return true
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            ownPage.set(Config.isOwn(app, url?.let(Uri::parse)))
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
            ownPage.set(Config.isOwn(app, url?.let(Uri::parse)))
        }

        // APK 1.7.0: printing and files (Shim.kt): as soon as a page of the site is shown, and again when it has loaded (runs once)
        override fun onPageCommitVisible(view: WebView, url: String?) {
            if (Config.isOwn(app, url?.let(Uri::parse))) Shim.inject(app, view)
        }

        override fun onPageFinished(view: WebView, url: String?) {
            CookieManager.getInstance().flush()
            if (Config.isOwn(app, url?.let(Uri::parse))) {
                Shim.inject(app, view)
                if (forgetHistory) { forgetHistory = false; view.clearHistory() }      // APK 1.6.2: the first page after a wipe
                view.evaluateJavascript("window.rishumApp&&window.rishumApp.network(${Net.online})", null)
                org.kvutza.rishum.signin.Signin.afterPageLoad()       // a registrar who unlocked before the page was there
                org.kvutza.rishum.mesh.Mesh.onPageLoaded()            // APK 1.7.0: receipts for own marks that came while it was away
            }
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame) return
            // the site was never loaded on this device and there is no connection: a short page that reloads by itself
            showingOffline = true
            val html = """<!doctype html><html dir="rtl" lang="he"><meta name="viewport" content="width=device-width,initial-scale=1">
                <body style="font-family:sans-serif;background:#f4f1ea;color:#1f2a22;display:grid;place-items:center;height:100vh;margin:0;text-align:center">
                <div><h2>${app.getString(R.string.offline_title)}</h2><p>${app.getString(R.string.offline_body)}</p>
                <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;padding:0 16px">
                <a href="${Config.baseUrl(app)}/" style="display:inline-block;padding:12px 22px;background:#334237;color:#fff;border-radius:10px;text-decoration:none">${app.getString(R.string.retry)}</a>
                <a href="rishum-native:wifi" style="display:inline-block;padding:12px 22px;border:1px solid #334237;color:#334237;border-radius:10px;text-decoration:none">${app.getString(R.string.offline_wifi)}</a></div></div></body></html>"""
            view.loadDataWithBaseURL(null, html, "text/html", "utf-8", null)
        }

        // a WebView whose renderer crashed (or was killed for memory) must be replaced, or the whole app goes down with it
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            if (view !== webView) return true
            val parent = view.parent as? ViewGroup
            parent?.removeView(view)
            view.destroy()
            webView = null
            val act = currentActivity()
            if (act != null && parent != null) attach(act, parent) else if (Status.current.waiting > 0) create(app).loadUrl(Config.baseUrl(app) + "/")
            return true
        }
    }

    private class Chrome(val app: Context) : WebChromeClient() {
        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            val act = currentActivity() ?: return false
            return act.chooseFile(callback, params)
        }

        // target="_blank" and window.open: the site's own pages open here, other sites outside
        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
            val temp = WebView(view.context)
            temp.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest): Boolean {
                    val uri = request.url
                    // APK 1.7.0: a file the page made (blob:, data:) opened in a new window: saved, like a download
                    if (uri.scheme == "blob" || uri.scheme == "data") Downloads.fromWebView(app, uri.toString(), null, null, null)
                    else if (Config.isOwn(app, uri)) webView?.loadUrl(uri.toString()) else openOutside(app, uri)
                    v.destroy()
                    return true
                }
            }
            (resultMsg.obj as WebView.WebViewTransport).webView = temp
            resultMsg.sendToTarget()
            return true
        }
    }
}
