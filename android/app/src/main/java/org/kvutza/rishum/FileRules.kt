package org.kvutza.rishum

import org.json.JSONObject
import java.net.URLDecoder

/**
 * APK 1.7.0: printing and files inside the app, the decisions without Android (JVM test: FileRulesTest). Downloads.kt, Transfers.kt,
 * Printing.kt and kiosk/PrintGuard.kt use these, so the test covers the real rules:
 *  - which file: what the page may hand over (a download or a copy to print), and how big;
 *  - which name: from the server's Content-Disposition, the link's download attribute or the address; never a path, always an extension;
 *  - when another app may open: never in a locked tablet (there a PDF is offered for printing instead);
 *  - the print dialog in a locked tablet: which screens may stay on top of the app, and when the guard is done.
 */
object FileRules {
    /** the most a download handed over by the page may weigh (it goes through the bridge in parts, into the app's cache first) */
    const val MAX_DOWNLOAD = 64L * 1024 * 1024
    /** the most a copy of a document to print may weigh (its CSS, fonts and images inlined) */
    const val MAX_PRINT = 32L * 1024 * 1024
    /** handovers open at the same time (a page that starts many and never ends them does not fill the cache) */
    const val MAX_OPEN = 4
    /** a handover that has not ended after this long is dropped */
    const val STALE_MS = 10 * 60_000L
    /** the longest file name kept (the extension stays) */
    const val MAX_NAME = 120

    const val PURPOSE_DOWNLOAD = "download"
    const val PURPOSE_PRINT = "print"

    /** what the page says about a file it hands over (RishumNative.fileBegin) */
    data class Meta(val purpose: String, val name: String, val mime: String, val size: Long, val base: String?, val page: String?)

    /** why a handover was refused (the app says so in a toast: a tap that shows nothing counts as broken) */
    enum class Refusal { BAD, TOO_BIG, BUSY }

    /** the handover's meta, or why it is refused: [meta]'s rules, and at most [MAX_OPEN] open at once */
    data class Admit(val meta: Meta?, val refusal: Refusal?)

    fun admit(json: String?, open: Int): Admit {
        val m = meta(json)
        if (m == null) {
            val o = try { JSONObject(json ?: "") } catch (_: Exception) { null }
            val max = when (o?.optString("purpose")) { PURPOSE_DOWNLOAD -> MAX_DOWNLOAD; PURPOSE_PRINT -> MAX_PRINT; else -> null }
            return Admit(null, if (max != null && o!!.optLong("size", -1) > max) Refusal.TOO_BIG else Refusal.BAD)
        }
        return if (open >= MAX_OPEN) Admit(null, Refusal.BUSY) else Admit(m, null)
    }

    /** null: refused (not JSON, an unknown purpose, a size that is negative or too big) */
    fun meta(json: String?): Meta? {
        val o = try { JSONObject(json ?: return null) } catch (_: Exception) { return null }
        val purpose = o.optString("purpose")
        val size = o.optLong("size", -1)
        val max = when (purpose) { PURPOSE_DOWNLOAD -> MAX_DOWNLOAD; PURPOSE_PRINT -> MAX_PRINT; else -> return null }
        if (size < 0 || size > max) return null
        val mime = cleanMime(o.optString("mime")) ?: if (purpose == PURPOSE_PRINT) "text/html" else "application/octet-stream"
        if (purpose == PURPOSE_PRINT && mime != "text/html") return null
        return Meta(purpose, o.optString("name").take(400), mime, size,
            o.optString("base").takeIf { it.isNotBlank() }?.take(2000), o.optString("page").takeIf { it.isNotBlank() }?.take(200))
    }

    /** "text/csv;charset=utf-8" -> "text/csv"; anything that is not type/subtype -> null */
    fun cleanMime(raw: String?): String? {
        val m = raw?.substringBefore(';')?.trim()?.lowercase() ?: return null
        return if (Regex("^[a-z0-9.+-]+/[a-z0-9.+-]+$").matches(m)) m else null
    }

    private val EXT = linkedMapOf(
        "application/pdf" to "pdf", "text/csv" to "csv", "text/plain" to "txt", "text/html" to "html", "application/json" to "json",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" to "xlsx", "application/vnd.ms-excel" to "xls",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" to "docx", "application/msword" to "doc",
        "image/jpeg" to "jpg", "image/png" to "png", "image/webp" to "webp", "image/gif" to "gif", "application/zip" to "zip",
        "application/vnd.android.package-archive" to "apk", "audio/mpeg" to "mp3", "video/mp4" to "mp4",
    )

    private val KNOWN_EXT = EXT.values.toSet() + setOf("jpeg", "htm", "pptx", "ppt", "odt", "ods", "rtf", "xml", "heic", "svg", "m4a", "wav")

    fun extensionFor(mime: String?): String? = EXT[cleanMime(mime)]

    /** the type of a file by its name's extension, when the server or the page did not say (or said only octet-stream) */
    fun mimeFor(name: String, given: String?): String {
        val clean = cleanMime(given)
        if (clean != null && clean != "application/octet-stream") return clean
        val ext = name.substringAfterLast('.', "").lowercase()
        if (ext == "jpeg") return "image/jpeg"
        return EXT.entries.firstOrNull { it.value == ext }?.key ?: clean ?: "application/octet-stream"
    }

    fun isPdf(mime: String?, name: String?): Boolean =
        cleanMime(mime) == "application/pdf" || name?.lowercase()?.endsWith(".pdf") == true

    /** an Android app's installer file: it is never opened from the app (opening it would start an install) */
    fun isApk(mime: String?, name: String?): Boolean =
        cleanMime(mime) == "application/vnd.android.package-archive" || name?.lowercase()?.endsWith(".apk") == true

    /**
     * A file name that is only a name: no folder (the last part after / or \), no control characters, none of \ / : * ? " < > |,
     * not hidden (a leading dot), at most [MAX_NAME] characters with its extension kept, and an extension from the type when it has
     * none. Empty: "rishum" with the extension.
     */
    fun safeName(raw: String?, mime: String?): String {
        var n = (raw ?: "").replace('\\', '/').substringAfterLast('/')
        n = n.replace(Regex("[\\u0000-\\u001f\\u007f\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]"), "")
            .replace(Regex("[:*?\"<>|]"), "_").trim().trimStart('.').trim()
        if (n == "." || n == "..") n = ""
        val ext = extensionFor(mime)
        if (n.isEmpty()) n = "rishum"
        // "דוח 1.12" is not an extension: the type's is added; "a.jpeg" or "a.xlsx" keep theirs
        val own = n.substringAfterLast('.', "").lowercase()
        if (ext != null && own != ext && own !in KNOWN_EXT) n = "$n.$ext"
        if (n.length > MAX_NAME) {
            val dot = n.lastIndexOf('.')
            val tail = if (dot > 0 && n.length - dot <= 10) n.substring(dot) else ""
            n = n.take(MAX_NAME - tail.length).trimEnd() + tail
        }
        return n
    }

    /** the name in a Content-Disposition header: filename*=UTF-8''… (RFC 5987) before filename="…"; inline or attachment */
    fun nameFromDisposition(disposition: String?): String? {
        if (disposition.isNullOrBlank()) return null
        Regex("filename\\*\\s*=\\s*([A-Za-z0-9_-]+)'[^']*'([^;]+)", RegexOption.IGNORE_CASE).find(disposition)?.let { m ->
            val charset = m.groupValues[1].ifEmpty { "UTF-8" }
            val v = m.groupValues[2].trim().trim('"')
            try { return URLDecoder.decode(v.replace("+", "%2B"), charset).takeIf { it.isNotBlank() } } catch (_: Exception) { }
        }
        Regex("filename\\s*=\\s*\"([^\"]*)\"", RegexOption.IGNORE_CASE).find(disposition)?.let { return it.groupValues[1].takeIf { n -> n.isNotBlank() } }
        Regex("filename\\s*=\\s*([^;\\s]+)", RegexOption.IGNORE_CASE).find(disposition)?.let { return it.groupValues[1].takeIf { n -> n.isNotBlank() } }
        return null
    }

    /** the last part of the address, when it looks like a file name (has an extension): /files/a%20b.pdf -> "a b.pdf" */
    fun nameFromUrl(url: String?): String? {
        val path = url?.substringBefore('#')?.substringBefore('?')?.substringAfter("://", "")?.substringAfter('/', "") ?: return null
        val last = path.substringAfterLast('/')
        val name = try { URLDecoder.decode(last.replace("+", "%2B"), "UTF-8") } catch (_: Exception) { last }
        return name.takeIf { it.contains('.') && !it.endsWith('.') }
    }

    /** the name a download from the server gets: the header's, else the address's, else "rishum" with the type's extension */
    fun downloadName(disposition: String?, url: String?, mime: String?): String =
        safeName(nameFromDisposition(disposition) ?: nameFromUrl(url), mime)

    /** a second file of the same name: "a.pdf" -> "a (1).pdf" */
    fun numbered(name: String, n: Int): String {
        if (n <= 0) return name
        val dot = name.lastIndexOf('.')
        return if (dot > 0) "${name.substring(0, dot)} ($n)${name.substring(dot)}" else "$name ($n)"
    }

    /** where a downloaded file goes */
    enum class Store { DOWNLOADS, PRIVATE, NONE }

    /** a private copy in a locked tablet is deleted after printing, at sign-out, and at the latest after this long */
    const val PRIVATE_MAX_AGE_MS = 60 * 60_000L

    /**
     * A phone, or a tablet that is not locked: Downloads, as on any device. A locked tablet (the manager's decision) keeps nothing in
     * the public Downloads, which every registrar after him would find: a PDF goes to the app's private cache, only to be printed, and
     * anything else is not kept at all (it is downloaded on a computer or a phone). A file the page sent without the script's token
     * (RishumNative.saveFile, which another site's iframe could also call) is never kept in a locked tablet.
     */
    fun store(locked: Boolean, mime: String?, name: String?, trusted: Boolean): Store = when {
        !locked -> Store.DOWNLOADS
        trusted && isPdf(mime, name) -> Store.PRIVATE
        else -> Store.NONE
    }

    /**
     * Another site's file (or a redirect away from the site) goes to Android's downloader, which saves it in the public Downloads: only
     * on a phone or a tablet that is not locked. A locked tablet fetches it in the app, under [store]'s rule (a PDF to print, or nothing).
     */
    fun systemDownload(locked: Boolean, own: Boolean): Boolean = !locked && !own

    /** what the window after saving offers */
    enum class After { OPEN, SHARE, PRINT }

    /**
     * A locked tablet never opens another app (the kiosk): a PDF may be printed from inside the app, and that is all. Anywhere else (a
     * phone, a released or unlocked tablet): open or share it with another app; an installer file is shared only, never opened. A file
     * without the script's token (RishumNative.saveFile) gets no window at all: only the toast that it was saved.
     */
    fun afterSave(locked: Boolean, mime: String?, name: String?, trusted: Boolean = true): List<After> = when {
        !trusted -> emptyList()
        locked -> if (isPdf(mime, name)) listOf(After.PRINT) else emptyList()
        isApk(mime, name) -> listOf(After.SHARE)
        else -> listOf(After.OPEN, After.SHARE)
    }

    /** another app's screen (open, share) may start from the app: never in a locked tablet */
    fun mayOpenOutside(locked: Boolean): Boolean = !locked

    /** the print job's name, which "Save as PDF" offers as the file name */
    fun jobName(title: String?): String {
        val t = safeName(title?.replace(Regex("\\.(pdf|xlsx|csv)$", RegexOption.IGNORE_CASE), ""), null)
        return if (title.isNullOrBlank()) "מערכת הרישום" else t
    }

    /** the paper the print dialog starts with: A4 or Letter, upright or on its side */
    data class Media(val letter: Boolean, val landscape: Boolean)

    /**
     * From the CSS of the document (its last unnamed @page size, which public/print.mjs sets): "215.9mm 279.4mm" -> Letter upright,
     * "297mm 210mm" -> A4 on its side, "A4 landscape", "letter". Anything else (no size, a custom one): null, the printer's default.
     */
    fun media(size: String?): Media? {
        val s = size?.trim()?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
        val mm = Regex("([0-9.]+)\\s*mm\\s+([0-9.]+)\\s*mm").find(s)
        if (mm != null) {
            val w = mm.groupValues[1].toDoubleOrNull() ?: return null
            val h = mm.groupValues[2].toDoubleOrNull() ?: return null
            val near = { a: Double, b: Double -> kotlin.math.abs(a - b) <= 2.0 }
            val (short, long) = if (w <= h) w to h else h to w
            val letter = when {
                near(short, 215.9) && near(long, 279.4) -> true
                near(short, 210.0) && near(long, 297.0) -> false
                else -> return null
            }
            return Media(letter, w > h)
        }
        val letter = when {
            "letter" in s -> true
            Regex("\\ba4\\b").containsMatchIn(s) -> false
            else -> return null
        }
        return Media(letter, "landscape" in s)
    }

    /** the guard's next step while the print dialog is open in a locked tablet (kiosk/PrintGuard.kt) */
    enum class Guard { WAIT, SEEN, DONE, CLOSE }

    /** Android's file picker (DocumentsUI): what "Save as PDF" in the print dialog opens */
    val FILE_PICKERS = setOf("com.google.android.documentsui", "com.android.documentsui")

    /**
     * What printing may show above the app in a locked tablet: the system's own screens ("android"), the print dialog's package and
     * the installed print services (a printer's own options); never one of [notAllowed] (Settings, Play, a browser), and never the file
     * picker: "Save as PDF" would leave a file on the tablet (the manager's decision), so choosing it closes the dialog.
     */
    fun guardAllowed(dialogs: Collection<String>, services: Collection<String>, notAllowed: Collection<String>): Set<String> =
        (dialogs + services).toSet() - notAllowed.toSet() - FILE_PICKERS + "android"

    /** the longest the print dialog may stay open in a locked tablet, whatever the idle time: after that it is closed */
    const val GUARD_LONGEST_MS = 15 * 60_000L
    /** the print dialog did not start (its adapter was never asked) within this long: it did not open, and the guard stops */
    const val GUARD_FIRST_MS = 20_000L
    /** the top screens could not be read for this long: the guard decides by whether the app's own screen has the focus */
    const val GUARD_UNKNOWN_MS = 60_000L

    /** the shortest the print dialog may stay open without use, whatever the idle time (the server allows an idle time of a minute) */
    const val GUARD_SHORTEST_MS = 5 * 60_000L
    /** the longest the print dialog may stay open at all, used or not (Android itself asks for a layout now and then) */
    const val GUARD_ABSOLUTE_MS = 30 * 60_000L

    /**
     * A use of the print dialog (its time starts over): a layout with other settings than before (PrintDocumentAdapter.onLayout with
     * oldAttributes != newAttributes; the first one has none before it). Android also asks for a layout with the same settings by
     * itself (the preview, a printer found, a printer that comes back), and writes the pages (onWrite): neither is a use.
     */
    fun layoutIsUse(oldAttributes: Any?, newAttributes: Any?): Boolean = oldAttributes != newAttributes

    /**
     * How long the print dialog may stay unused: the idle time of whoever is signed in (the same as the lock for no use: a dialog with
     * the last registrar's document must not stay over the code screen), between [GUARD_SHORTEST_MS] (a normal print with a short idle
     * time is not cut) and [GUARD_LONGEST_MS]. No idle time: the ceiling. "Unused" counts from the dialog's last request for the
     * document with other settings (a change in it: [layoutIsUse]); open [GUARD_ABSOLUTE_MS] in all, it closes anyway.
     */
    fun guardLimitMs(idleMinutes: Int?): Long =
        if (idleMinutes != null && idleMinutes > 0) (idleMinutes * 60_000L).coerceIn(GUARD_SHORTEST_MS, GUARD_LONGEST_MS) else GUARD_LONGEST_MS

    /**
     * What the guard knows besides the top screens: seen (a printing screen was on top), started and finished (the print dialog
     * asked for the document, and was done with it: PrintDocumentAdapter.onStart, onFinish), how long since the print (elapsed) and
     * since the dialog's last request (unused, measured against the limit, [guardLimitMs]), how long the top screens have been
     * unknown, and whether the app's own screen has the focus.
     */
    data class GuardState(val seen: Boolean, val started: Boolean, val finished: Boolean, val elapsedMs: Long, val limitMs: Long,
                          val unknownMs: Long, val appOnTop: Boolean, val unusedMs: Long = elapsedMs)

    /**
     * tops: the package of the top screen of each of the app's tasks (null: could not be read).
     *  - another app's screen that is not part of printing (Settings, Play, a browser, the file picker): CLOSE, at any time;
     *  - nothing could be read: WAIT, for [GUARD_UNKNOWN_MS]; then DONE if the app has the focus, else CLOSE (also DONE at once when
     *    the dialog is finished and the app has the focus);
     *  - a printing screen (the dialog, a print service's own screen): SEEN; unused for the limit (the idle time), or open for
     *    [GUARD_ABSOLUTE_MS] whatever the use: CLOSE;
     *  - only the app: DONE once a printing screen was seen or the dialog finished; also when the dialog did not start within
     *    [GUARD_FIRST_MS] (it did not open: the guard must not stay on and close an upload's camera later), or after the limit; else WAIT.
     */
    fun guard(tops: List<String?>, own: String, allowed: Set<String>, s: GuardState): Guard {
        val known = tops.filterNotNull()
        if (known.any { it != own && it !in allowed }) return Guard.CLOSE
        if (known.isEmpty()) return when {
            s.finished && s.appOnTop -> Guard.DONE
            s.unknownMs >= GUARD_UNKNOWN_MS -> if (s.appOnTop) Guard.DONE else Guard.CLOSE
            else -> Guard.WAIT
        }
        val over = s.unusedMs >= s.limitMs || s.elapsedMs >= GUARD_ABSOLUTE_MS      // unused for the limit, or open 30 minutes in all
        if (known.any { it != own }) return if (over) Guard.CLOSE else Guard.SEEN
        return when {
            s.seen || s.finished -> Guard.DONE
            !s.started && s.elapsedMs >= GUARD_FIRST_MS -> Guard.DONE
            over -> Guard.DONE
            else -> Guard.WAIT
        }
    }

    /** a sign-out (Signin.lockDown) closes a print dialog: the app is brought up again every [CLOSING_RETRY_MS] until it is done */
    const val CLOSING_RETRY_MS = 2_000L
    /** the app on top this long while the dialog never said it is done (onFinish): done anyway (a print spooler that went away) */
    const val CLOSING_SETTLE_MS = 10_000L

    /**
     * The guard closing the dialog (a sign-out, or the code screen, while it was open): CLOSE (bring the app up again) until the app
     * is on top (its own screen on top of every task; nothing could be read: its focus) and the dialog is done (onFinish), or the app
     * has been on top for [CLOSING_SETTLE_MS]: DONE.
     */
    fun closing(tops: List<String?>, own: String, appOnTop: Boolean, dialogOpen: Boolean, appUpForMs: Long): Guard =
        if (appUp(tops, own, appOnTop) && (!dialogOpen || appUpForMs >= CLOSING_SETTLE_MS)) Guard.DONE else Guard.CLOSE

    /** the app's own screen is on top of every task of it (nothing could be read: the app has the focus) */
    fun appUp(tops: List<String?>, own: String, appOnTop: Boolean): Boolean {
        val known = tops.filterNotNull()
        return if (known.isEmpty()) appOnTop else known.all { it == own }
    }
}
