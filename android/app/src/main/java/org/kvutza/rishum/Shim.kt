package org.kvutza.rishum

import android.content.Context
import android.webkit.WebView
import java.security.MessageDigest
import java.security.SecureRandom

/**
 * APK 1.7.0: the script that gives the site printing and files inside the app (assets/rishum-shim.js). WebHost runs it in the main
 * frame of every page of the site, as soon as the page is shown and again when it has loaded (it runs once per page).
 *
 * The bridge (RishumNative) is visible in every frame of the WebView, also in another site's iframe, and Bridge.allowed() only knows
 * that the main frame is the site. So the new calls (fileBegin, fileChunk, fileEnd, fileAbort, printPage) also need a token: random
 * for every start of the app, written into the script, and known only to the script in the site's own page.
 */
object Shim {
    private const val ASSET = "rishum-shim.js"
    private const val PLACEHOLDER = "__RISHUM_TOKEN__"

    val token: String by lazy {
        val b = ByteArray(16).also { SecureRandom().nextBytes(it) }
        b.joinToString("") { "%02x".format(it) }
    }

    @Volatile private var source: String? = null

    private fun script(ctx: Context): String? = source ?: try {
        ctx.applicationContext.assets.open(ASSET).bufferedReader(Charsets.UTF_8).use { it.readText() }.replace(PLACEHOLDER, token).also { source = it }
    } catch (_: Exception) { null }

    /** runs the script in the page now shown (the caller checked that it is the site) */
    fun inject(ctx: Context, view: WebView) {
        val js = script(ctx) ?: return
        try { view.evaluateJavascript(js, null) } catch (_: Exception) { }
    }

    /** the token the script sent, compared in constant time */
    fun tokenOk(t: String?): Boolean = t != null && MessageDigest.isEqual(t.toByteArray(Charsets.UTF_8), token.toByteArray(Charsets.UTF_8))
}
