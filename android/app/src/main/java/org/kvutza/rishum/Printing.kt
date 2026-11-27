package org.kvutza.rishum

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.net.Uri
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import org.json.JSONObject
import org.kvutza.rishum.kiosk.Kiosk
import org.kvutza.rishum.kiosk.PrintGuard
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileOutputStream

/**
 * APK 1.7.0: Android's print dialog (PrintManager) for the site. A WebView does nothing on print(); the app's script
 * (assets/rishum-shim.js) brings the call here:
 *  - the page itself (window.print(), e.g. the booklet): the app's own WebView prints it, with the page's print CSS;
 *  - an iframe of the site (public/print.mjs, the PDF on the letterhead): a copy of its document, with everything inlined, is loaded
 *    in a WebView off the screen, with no network beyond the site and no script of its own, and printed from there;
 *  - a PDF that was saved (the window after a download, in a locked tablet): its bytes as they are.
 * The dialog offers the printers and "Save as PDF". In a locked tablet PrintGuard watches it (kiosk/PrintGuard.kt), and "Save as
 * PDF" is blocked there: choosing it closes the dialog ("not available in a locked tablet"), since no file may stay on the tablet.
 */
object Printing {
    /** the WebViews off the screen that are being printed (kept until the dialog is done with them) */
    private val held = mutableSetOf<WebView>()

    /** the page itself, from the bridge (RishumNative.printPage): { title, page } */
    fun printPage(metaJson: String?) = Main.post {
        val act = WebHost.currentActivity() ?: return@post
        val wv = WebHost.view() ?: return@post
        val meta = try { JSONObject(metaJson ?: "{}") } catch (_: Exception) { JSONObject() }
        val name = FileRules.jobName(meta.optString("title"))
        start(act, name, wv.createPrintDocumentAdapter(name), meta.optString("page"))
    }

    /** a copy of an iframe's document (Transfers.kt, main thread); the file is deleted here */
    @SuppressLint("SetJavaScriptEnabled")
    fun printCopy(app: Context, file: File, meta: FileRules.Meta) {
        val html = try { file.readText(Charsets.UTF_8) } catch (_: Exception) { null } finally { file.delete() }
        val act = WebHost.currentActivity()
        if (html == null || act == null || act.isFinishing) return
        val base = meta.base?.takeIf { Config.isOwn(app, Uri.parse(it)) } ?: (Config.baseUrl(app) + "/")
        val name = FileRules.jobName(meta.name)
        val wv = WebView(act)
        held += wv
        with(wv.settings) {
            // only for the check below (fonts and images are in): the copy has no script, and nothing here talks to the app
            javaScriptEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            textZoom = 100
        }
        var started = false
        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
            // the copy came with its files inlined; anything still missing may come from the site only
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                if (request.url.scheme == "data" || Config.isOwn(app, request.url)) null
                else WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(ByteArray(0)))
            override fun onPageFinished(view: WebView, url: String?) {
                if (started) return
                started = true
                whenReady(view, System.currentTimeMillis()) {
                    if (act.isFinishing) { release(view); return@whenReady }
                    start(act, name, view.createPrintDocumentAdapter(name), meta.page) { release(view) }   // let go when the dialog is done
                }
            }
        }
        wv.loadDataWithBaseURL(base, html, "text/html", "utf-8", null)
        Main.later(30 * 60_000L) { release(wv) }          // a dialog that never finished
    }

    /** a saved PDF, as it is (the window after a download); a locked tablet's private copy is deleted once the dialog is done with it */
    fun printPdf(act: Activity, saved: Downloads.Saved) {
        start(act, FileRules.jobName(saved.name), PdfAdapter(act.applicationContext, saved), null) { try { saved.file?.delete() } catch (_: Exception) { } }
    }

    /** the print dialogs that were opened and are not done yet (PrintGuard.onLockDown closes them at a sign-out) */
    private val openDialogs = mutableSetOf<Any>()

    fun dialogOpen(): Boolean = openDialogs.isNotEmpty()

    /** the guard closed the dialogs (PrintGuard's closing is done): one whose print service never said it was done goes too */
    fun forgetDialogs() = openDialogs.clear()

    /** the fonts and images of the copy are in (at most 6 seconds), then a moment for the layout */
    private fun whenReady(view: WebView, since: Long, then: () -> Unit) {
        val check = "(function(){try{document.fonts.forEach(function(f){if(f.status==='unloaded')f.load().catch(function(){})});" +
            "return document.fonts.status==='loaded'&&Array.prototype.every.call(document.images,function(i){return i.complete})}catch(e){return true}})()"
        view.evaluateJavascript(check) { ready ->
            if (ready == "true" || System.currentTimeMillis() - since > 6_000) Main.later(250) { then() }
            else Main.later(150) { whenReady(view, since, then) }
        }
    }

    private fun release(view: WebView) {
        if (!held.remove(view)) return
        try { view.stopLoading(); view.destroy() } catch (_: Exception) { }
    }

    /**
     * Opens the print dialog. done: once the dialog is done with the document (printed or cancelled), or when it could not open.
     * In a locked tablet the guard starts only once PrintManager took the job (a dialog that never opened must not leave it on).
     */
    private fun start(act: Activity, name: String, adapter: PrintDocumentAdapter, page: String?, done: () -> Unit = {}) {
        val pm = act.getSystemService(PrintManager::class.java)
        if (pm == null) { done(); return }
        val attrs = PrintAttributes.Builder().apply {
            FileRules.media(page)?.let { m ->
                val size = if (m.letter) PrintAttributes.MediaSize.NA_LETTER else PrintAttributes.MediaSize.ISO_A4
                setMediaSize(if (m.landscape) size.asLandscape() else size.asPortrait())
            }
        }.build()
        val job = Any()
        val printed = try { pm.print(name, Tracked(adapter, job, done), attrs) } catch (_: Exception) { null }
        if (printed == null) { done(); Toast.makeText(act, R.string.print_failed, Toast.LENGTH_LONG).show(); return }
        openDialogs += job
        if (Kiosk.isLocked(act)) PrintGuard.start(act, job)
    }

    /** the adapter, telling the guard when the dialog opened (onStart) and when it is done (onFinish), and then [done] */
    private class Tracked(private val inner: PrintDocumentAdapter, private val job: Any, private val done: () -> Unit) : PrintDocumentAdapter() {
        override fun onStart() { inner.onStart(); PrintGuard.dialogStarted(job) }
        // a layout with other settings: the user changed one in the dialog (it is in use: the guard's time starts over). Android's own
        // layouts with the same settings, and the writing of the pages, are no use (FileRules.layoutIsUse)
        override fun onLayout(old: PrintAttributes?, new: PrintAttributes?, cancel: CancellationSignal?, cb: LayoutResultCallback?, extras: Bundle?) {
            if (FileRules.layoutIsUse(old, new)) PrintGuard.dialogUsed(job)
            inner.onLayout(old, new, cancel, cb, extras)
        }
        override fun onWrite(pages: Array<out PageRange>?, dest: ParcelFileDescriptor?, cancel: CancellationSignal?, cb: WriteResultCallback?) =
            inner.onWrite(pages, dest, cancel, cb)
        override fun onFinish() {
            try { inner.onFinish() } finally {
                Main.post { Printing.openDialogs.remove(job); done() }
                PrintGuard.dialogFinished(job)
            }
        }
    }

    /** a PDF file printed as it is: its pages are the document's */
    private class PdfAdapter(private val app: Context, private val saved: Downloads.Saved) : PrintDocumentAdapter() {
        override fun onLayout(old: PrintAttributes?, new: PrintAttributes?, cancel: CancellationSignal?, cb: LayoutResultCallback?, extras: Bundle?) {
            if (cancel?.isCanceled == true) { cb?.onLayoutCancelled(); return }
            cb?.onLayoutFinished(PrintDocumentInfo.Builder(saved.name).setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
                .setPageCount(PrintDocumentInfo.PAGE_COUNT_UNKNOWN).build(), old != new)
        }

        override fun onWrite(pages: Array<out PageRange>?, dest: ParcelFileDescriptor?, cancel: CancellationSignal?, cb: WriteResultCallback?) {
            Thread {
                try {
                    (saved.file?.inputStream() ?: app.contentResolver.openInputStream(saved.uri)!!).use { input ->
                        FileOutputStream(dest!!.fileDescriptor).use { input.copyTo(it) }
                    }
                    if (cancel?.isCanceled == true) cb?.onWriteCancelled() else cb?.onWriteFinished(arrayOf(PageRange.ALL_PAGES))
                } catch (e: Exception) { cb?.onWriteFailed(e.message) }
            }.start()
        }
    }
}
