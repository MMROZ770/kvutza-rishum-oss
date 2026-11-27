package org.kvutza.rishum

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** APK 1.7.0: printing and files in the app (FileRules.kt): which file, which name, when another app may open, the print guard */
class FileRulesTest {
    private val pdf = "application/pdf"
    private val xlsx = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

    // ===== which file =====

    @Test fun aHandoverNeedsAKnownPurposeAndASizeWithinTheLimit() {
        val m = FileRules.meta("""{"purpose":"download","name":"נוכחות.xlsx","mime":"$xlsx","size":1234}""")!!
        assertEquals("download", m.purpose); assertEquals("נוכחות.xlsx", m.name); assertEquals(xlsx, m.mime); assertEquals(1234L, m.size)
        assertNull(FileRules.meta("""{"purpose":"upload","size":1}"""))                  // only download and print
        assertNull(FileRules.meta("""{"purpose":"download"}"""))                         // no size
        assertNull(FileRules.meta("""{"purpose":"download","size":-1}"""))
        assertNull(FileRules.meta("""{"purpose":"download","size":${FileRules.MAX_DOWNLOAD + 1}}"""))
        assertTrue(FileRules.meta("""{"purpose":"download","size":${FileRules.MAX_DOWNLOAD}}""") != null)
        assertNull(FileRules.meta("""{"purpose":"print","mime":"text/html","size":${FileRules.MAX_PRINT + 1}}"""))
        assertNull(FileRules.meta("not json"))
        assertNull(FileRules.meta(null))
        // an empty file is a file
        assertEquals(0L, FileRules.meta("""{"purpose":"download","size":0}""")!!.size)
        // no type: octet-stream (the name decides later)
        assertEquals("application/octet-stream", FileRules.meta("""{"purpose":"download","size":3,"mime":""}""")!!.mime)
    }

    @Test fun aCopyToPrintIsHtmlOnlyAndKeepsItsBaseAndPage() {
        val m = FileRules.meta("""{"purpose":"print","name":"דוח","mime":"text/html","size":10,"base":"https://rishum.school.example/students","page":"215.9mm 279.4mm"}""")!!
        assertEquals("https://rishum.school.example/students", m.base); assertEquals("215.9mm 279.4mm", m.page)
        assertEquals("text/html", FileRules.meta("""{"purpose":"print","size":10}""")!!.mime)
        assertNull(FileRules.meta("""{"purpose":"print","mime":"application/pdf","size":10}"""))
        assertNull(FileRules.meta("""{"purpose":"print","mime":"text/html","size":10,"base":""}""")!!.base)
    }

    @Test fun typesAreCleaned() {
        assertEquals("text/csv", FileRules.cleanMime("text/csv;charset=utf-8"))
        assertEquals("application/pdf", FileRules.cleanMime(" Application/PDF "))
        assertNull(FileRules.cleanMime("nonsense"))
        assertNull(FileRules.cleanMime(""))
        assertNull(FileRules.cleanMime(null))
    }

    // ===== which name =====

    @Test fun aNameIsOnlyAName() {
        assertEquals("passwd", FileRules.safeName("../../etc/passwd", null))
        assertEquals("a.pdf", FileRules.safeName("C:\\Users\\x\\a.pdf", pdf))
        assertEquals("rishum.pdf", FileRules.safeName("..", pdf))
        assertEquals("hidden.csv", FileRules.safeName(".hidden.csv", "text/csv"))
        assertEquals("a_b_c_.txt", FileRules.safeName("a:b*c?.txt", "text/plain"))
        assertEquals("ab.txt", FileRules.safeName("a\u0000b\u202e.txt", "text/plain"))       // control and direction characters
        assertEquals("rishum", FileRules.safeName("", null))
        assertEquals("rishum.xlsx", FileRules.safeName(null, xlsx))
    }

    @Test fun theExtensionComesFromTheTypeWhenMissing() {
        assertEquals("נוכחות.xlsx", FileRules.safeName("נוכחות", xlsx))
        assertEquals("נוכחות.xlsx", FileRules.safeName("נוכחות.xlsx", xlsx))
        assertEquals("photo.jpeg", FileRules.safeName("photo.jpeg", "image/jpeg"))           // a known extension stays
        assertEquals("דוח 1.12.pdf", FileRules.safeName("דוח 1.12", pdf))                     // "12" is no extension
        assertEquals("data.bin", FileRules.safeName("data.bin", "application/octet-stream"))
    }

    @Test fun aLongNameKeepsItsExtension() {
        val n = FileRules.safeName("א".repeat(300) + ".pdf", pdf)
        assertEquals(FileRules.MAX_NAME, n.length)
        assertTrue(n.endsWith(".pdf"))
    }

    @Test fun theServersNameComesFromContentDisposition() {
        // the server (src/server.mjs): filename*=UTF-8''<percent-encoded>, inline or attachment
        assertEquals("סיכום נוכחות.pdf", FileRules.nameFromDisposition("inline; filename*=UTF-8''%D7%A1%D7%99%D7%9B%D7%95%D7%9D%20%D7%A0%D7%95%D7%9B%D7%97%D7%95%D7%AA.pdf"))
        assertEquals("a+b.pdf", FileRules.nameFromDisposition("attachment; filename*=UTF-8''a+b.pdf"))
        assertEquals("report.pdf", FileRules.nameFromDisposition("attachment; filename=\"report.pdf\""))
        assertEquals("report.pdf", FileRules.nameFromDisposition("attachment; filename=report.pdf; size=3"))
        // both: the encoded one wins
        assertEquals("דוח.pdf", FileRules.nameFromDisposition("attachment; filename=\"x.pdf\"; filename*=UTF-8''%D7%93%D7%95%D7%97.pdf"))
        assertNull(FileRules.nameFromDisposition("inline"))
        assertNull(FileRules.nameFromDisposition(null))
    }

    @Test fun elseTheAddressElseRishum() {
        assertEquals("a b.pdf", FileRules.nameFromUrl("https://rishum.school.example/files/a%20b.pdf?x=1"))
        assertNull(FileRules.nameFromUrl("https://rishum.school.example/api/document?id=5"))
        assertEquals("document.pdf", FileRules.downloadName(null, "https://rishum.school.example/api/document.pdf", pdf))
        assertEquals("rishum.pdf", FileRules.downloadName(null, "https://rishum.school.example/api/document?id=5", pdf))
        assertEquals("סיכום.pdf", FileRules.downloadName("inline; filename*=UTF-8''%D7%A1%D7%99%D7%9B%D7%95%D7%9D.pdf", "https://rishum.school.example/api/x?id=1", pdf))
        // the header cannot lead outside Downloads
        assertEquals("evil.pdf", FileRules.downloadName("attachment; filename=\"../../evil.pdf\"", "https://x/y", pdf))
    }

    @Test fun aSecondFileOfTheSameNameGetsANumber() {
        assertEquals("a.pdf", FileRules.numbered("a.pdf", 0))
        assertEquals("a (1).pdf", FileRules.numbered("a.pdf", 1))
        assertEquals("a (2)", FileRules.numbered("a", 2))
    }

    @Test fun theTypeByTheNameWhenTheServerDidNotSay() {
        assertEquals(pdf, FileRules.mimeFor("a.pdf", null))
        assertEquals(pdf, FileRules.mimeFor("a.PDF", "application/octet-stream"))
        assertEquals("image/jpeg", FileRules.mimeFor("a.jpeg", ""))
        assertEquals("text/csv", FileRules.mimeFor("a.pdf", "text/csv"))                    // what the server said wins
        assertEquals("application/octet-stream", FileRules.mimeFor("a.unknown", null))
        assertTrue(FileRules.isPdf(null, "x.pdf")); assertTrue(FileRules.isPdf(pdf, "x")); assertFalse(FileRules.isPdf("text/csv", "x.csv"))
    }

    // ===== when another app may open =====

    @Test fun aLockedTabletNeverOpensAnotherAppAndOffersToPrintAPdf() {
        assertEquals(listOf(FileRules.After.PRINT), FileRules.afterSave(locked = true, mime = pdf, name = "a.pdf"))
        assertEquals(emptyList<FileRules.After>(), FileRules.afterSave(true, xlsx, "a.xlsx"))
        assertFalse(FileRules.mayOpenOutside(locked = true))
    }

    @Test fun aLockedTabletKeepsNothingInDownloads() {
        // the manager's decision: a PDF only as a private copy to print, anything else not at all
        assertEquals(FileRules.Store.PRIVATE, FileRules.store(locked = true, mime = pdf, name = "a.pdf", trusted = true))
        assertEquals(FileRules.Store.PRIVATE, FileRules.store(true, "application/octet-stream", "a.pdf", true))
        assertEquals(FileRules.Store.NONE, FileRules.store(true, xlsx, "a.xlsx", true))
        assertEquals(FileRules.Store.NONE, FileRules.store(true, "text/csv", "a.csv", true))
        // without the script's token (RishumNative.saveFile): nothing in a locked tablet, not even a PDF
        assertEquals(FileRules.Store.NONE, FileRules.store(true, pdf, "a.pdf", false))
        // a phone or a released tablet: Downloads, as on any device
        assertEquals(FileRules.Store.DOWNLOADS, FileRules.store(false, xlsx, "a.xlsx", true))
        assertEquals(FileRules.Store.DOWNLOADS, FileRules.store(false, pdf, "a.pdf", false))
        assertEquals(60 * 60_000L, FileRules.PRIVATE_MAX_AGE_MS)
    }

    @Test fun aPhoneOrAReleasedTabletOpensOrShares() {
        assertEquals(listOf(FileRules.After.OPEN, FileRules.After.SHARE), FileRules.afterSave(false, pdf, "a.pdf"))
        assertEquals(listOf(FileRules.After.OPEN, FileRules.After.SHARE), FileRules.afterSave(false, "text/csv", "a.csv"))
        assertTrue(FileRules.mayOpenOutside(locked = false))
    }

    @Test fun anInstallerIsNeverOpenedAndAFileWithoutTheTokenGetsNoWindow() {
        assertEquals(listOf(FileRules.After.SHARE), FileRules.afterSave(false, "application/vnd.android.package-archive", "rishum.apk"))
        assertEquals(listOf(FileRules.After.SHARE), FileRules.afterSave(false, "application/octet-stream", "rishum-1.7.0.APK"))
        assertTrue(FileRules.isApk(null, "x.apk")); assertFalse(FileRules.isApk(pdf, "x.pdf"))
        assertEquals(emptyList<FileRules.After>(), FileRules.afterSave(false, pdf, "a.pdf", trusted = false))
        assertEquals(emptyList<FileRules.After>(), FileRules.afterSave(true, pdf, "a.pdf", trusted = false))
    }

    @Test fun aRefusedHandoverSaysWhy() {
        val ok = FileRules.admit("""{"purpose":"download","size":10}""", open = 0)
        assertTrue(ok.meta != null && ok.refusal == null)
        assertEquals(FileRules.Refusal.TOO_BIG, FileRules.admit("""{"purpose":"download","size":${FileRules.MAX_DOWNLOAD + 1}}""", 0).refusal)
        assertEquals(FileRules.Refusal.TOO_BIG, FileRules.admit("""{"purpose":"print","mime":"text/html","size":${FileRules.MAX_PRINT + 1}}""", 0).refusal)
        assertEquals(FileRules.Refusal.BUSY, FileRules.admit("""{"purpose":"download","size":10}""", FileRules.MAX_OPEN).refusal)
        assertEquals(FileRules.Refusal.BAD, FileRules.admit("""{"purpose":"upload","size":10}""", 0).refusal)
        assertEquals(FileRules.Refusal.BAD, FileRules.admit("nonsense", 0).refusal)
        assertNull(FileRules.admit("""{"purpose":"download","size":10}""", FileRules.MAX_OPEN).meta)
    }

    // ===== printing =====

    @Test fun thePaperFromThePagesCss() {
        // public/print.mjs: @page { size: <w>mm <h>mm }, Letter or A4, upright or on its side
        assertEquals(FileRules.Media(letter = true, landscape = false), FileRules.media("215.9mm 279.4mm"))
        assertEquals(FileRules.Media(letter = true, landscape = true), FileRules.media("279.4mm 215.9mm"))
        assertEquals(FileRules.Media(letter = false, landscape = false), FileRules.media("210mm 297mm"))
        assertEquals(FileRules.Media(letter = false, landscape = true), FileRules.media("297mm 210mm"))
        assertEquals(FileRules.Media(letter = false, landscape = true), FileRules.media("A4 landscape"))
        assertEquals(FileRules.Media(letter = true, landscape = false), FileRules.media("letter"))
        assertNull(FileRules.media("100mm 100mm"))        // a custom size: the printer's default
        assertNull(FileRules.media("auto"))
        assertNull(FileRules.media(""))
        assertNull(FileRules.media(null))
    }

    @Test fun theJobNameIsTheTitle() {
        assertEquals("נוכחות כיתה א", FileRules.jobName("נוכחות כיתה א"))
        assertEquals("נוכחות", FileRules.jobName("נוכחות.pdf"))
        assertEquals("a_b", FileRules.jobName("a/b".replace('/', ':')))
        assertEquals("מערכת הרישום", FileRules.jobName(""))
        assertEquals("מערכת הרישום", FileRules.jobName(null))
    }

    private val own = "org.kvutza.rishum"
    private val printing = setOf("android", "com.android.printspooler", "com.example.printservice")
    private fun st(seen: Boolean = false, started: Boolean = false, finished: Boolean = false, elapsed: Long = 1_000,
                   limit: Long = FileRules.GUARD_LONGEST_MS, unknown: Long = 0, onTop: Boolean = false) =
        FileRules.GuardState(seen, started, finished, elapsed, limit, unknown, onTop)
    private fun guard(vararg tops: String?, s: FileRules.GuardState) = FileRules.guard(tops.toList(), own, printing, s)

    @Test fun theGuardClosesAnythingThatIsNotPrinting() {
        // the dialog asked for the document but is not on top yet: wait; a slow dialog (after 15 seconds) is still guarded
        assertEquals(FileRules.Guard.WAIT, guard(own, s = st(started = true, elapsed = 1_000)))
        assertEquals(FileRules.Guard.WAIT, guard(own, s = st(started = true, elapsed = 30_000)))
        assertEquals(FileRules.Guard.SEEN, guard("com.android.printspooler", s = st(started = true, elapsed = 30_000)))
        // the dialog, or a print service's own screen: seen
        assertEquals(FileRules.Guard.SEEN, guard("com.example.printservice", s = st(seen = true)))
        // the dialog closed (the app on top again, or the dialog said it is done): done
        assertEquals(FileRules.Guard.DONE, guard(own, s = st(seen = true, started = true)))
        assertEquals(FileRules.Guard.DONE, guard(own, s = st(started = true, finished = true)))
        // Settings, Play, a browser on top of the app's task: closed at once, at any time, also after the dialog finished
        assertEquals(FileRules.Guard.CLOSE, guard("com.android.settings", s = st(seen = true)))
        assertEquals(FileRules.Guard.CLOSE, guard("com.android.vending", s = st(seen = true)))
        assertEquals(FileRules.Guard.CLOSE, guard(own, "com.android.chrome", s = st()))
        assertEquals(FileRules.Guard.CLOSE, guard("com.android.settings", s = st(finished = true, elapsed = FileRules.GUARD_LONGEST_MS * 2)))
    }

    @Test fun theDialogClosesAtTheIdleTimeOfWhoeverIsIn() {
        // the limit is his idle time, between 5 and 15 minutes (the server allows a minute: a normal print is not cut); none: 15
        assertEquals(7 * 60_000L, FileRules.guardLimitMs(7))
        assertEquals(FileRules.GUARD_SHORTEST_MS, FileRules.guardLimitMs(1))
        assertEquals(5 * 60_000L, FileRules.GUARD_SHORTEST_MS)
        assertEquals(FileRules.GUARD_LONGEST_MS, FileRules.guardLimitMs(60))
        assertEquals(FileRules.GUARD_LONGEST_MS, FileRules.guardLimitMs(0))
        assertEquals(FileRules.GUARD_LONGEST_MS, FileRules.guardLimitMs(null))
        val limit = FileRules.guardLimitMs(7)
        assertEquals(FileRules.Guard.SEEN, guard("com.android.printspooler", s = st(seen = true, started = true, elapsed = limit - 1, limit = limit)))
        assertEquals(FileRules.Guard.CLOSE, guard("com.android.printspooler", s = st(seen = true, started = true, elapsed = limit, limit = limit)))
        // the ceiling, for anyone
        assertEquals(FileRules.Guard.CLOSE, guard("com.example.printservice", s = st(seen = true, elapsed = FileRules.GUARD_LONGEST_MS)))
    }

    @Test fun theTimeCountsFromTheDialogsLastUse() {
        // a change of a setting in the dialog (onLayout, onWrite) starts the time over: 20 minutes open, used a minute ago, stays
        val limit = FileRules.guardLimitMs(5)
        val inUse = FileRules.GuardState(seen = true, started = true, finished = false, elapsedMs = 20 * 60_000L, limitMs = limit,
            unknownMs = 0, appOnTop = false, unusedMs = 60_000)
        assertEquals(FileRules.Guard.SEEN, guard("com.android.printspooler", s = inUse))
        assertEquals(FileRules.Guard.CLOSE, guard("com.android.printspooler", s = inUse.copy(unusedMs = limit)))
    }

    @Test fun onlyAChangedLayoutIsAUseAndHalfAnHourIsTheEnd() {
        // Android's own layouts with the same settings (the preview, a printer found or back) are no use; the first one is
        assertFalse(FileRules.layoutIsUse("A4", "A4"))
        assertTrue(FileRules.layoutIsUse("A4", "Letter"))
        assertTrue(FileRules.layoutIsUse(null, "A4"))
        // used a moment ago, but open for 30 minutes: closed (a tablet on its charger with a printer that keeps coming back)
        assertEquals(30 * 60_000L, FileRules.GUARD_ABSOLUTE_MS)
        val busy = FileRules.GuardState(seen = true, started = true, finished = false, elapsedMs = FileRules.GUARD_ABSOLUTE_MS - 1,
            limitMs = FileRules.GUARD_LONGEST_MS, unknownMs = 0, appOnTop = false, unusedMs = 1_000)
        assertEquals(FileRules.Guard.SEEN, guard("com.android.printspooler", s = busy))
        assertEquals(FileRules.Guard.CLOSE, guard("com.android.printspooler", s = busy.copy(elapsedMs = FileRules.GUARD_ABSOLUTE_MS)))
        assertEquals(FileRules.Guard.DONE, guard(own, s = busy.copy(seen = false, elapsedMs = FileRules.GUARD_ABSOLUTE_MS)))
    }

    @Test fun aSignOutKeepsClosingTheDialogUntilItIsGone() {
        // the dialog (or anything) still over the app: bring the app up again (every 2 seconds), however long it takes
        assertEquals(FileRules.Guard.CLOSE, FileRules.closing(listOf("com.android.printspooler"), own, appOnTop = false, dialogOpen = true, appUpForMs = 0))
        assertEquals(FileRules.Guard.CLOSE, FileRules.closing(listOf("com.android.printspooler"), own, false, dialogOpen = false, appUpForMs = 0))
        // the app on top, and the dialog said it is done: done
        assertEquals(FileRules.Guard.DONE, FileRules.closing(listOf(own), own, appOnTop = true, dialogOpen = false, appUpForMs = 0))
        // the app on top but the dialog did not say so yet: keep trying, for 10 seconds (a spooler that went away)
        assertEquals(FileRules.Guard.CLOSE, FileRules.closing(listOf(own), own, true, dialogOpen = true, appUpForMs = 5_000))
        assertEquals(FileRules.Guard.DONE, FileRules.closing(listOf(own), own, true, dialogOpen = true, appUpForMs = FileRules.CLOSING_SETTLE_MS))
        // nothing could be read: the app's focus decides whether it is on top
        assertEquals(FileRules.Guard.DONE, FileRules.closing(listOf(null), own, appOnTop = true, dialogOpen = false, appUpForMs = 0))
        assertEquals(FileRules.Guard.CLOSE, FileRules.closing(emptyList(), own, appOnTop = false, dialogOpen = false, appUpForMs = 0))
        assertTrue(FileRules.appUp(listOf(own, own), own, false)); assertFalse(FileRules.appUp(listOf(own, "com.android.settings"), own, true))
        assertEquals(2_000L, FileRules.CLOSING_RETRY_MS)
    }

    @Test fun aDialogThatDidNotOpenStopsTheGuard() {
        // the dialog never asked for the document: after 20 seconds the guard stops (an upload's camera later is not closed)
        assertEquals(FileRules.Guard.WAIT, guard(own, s = st(started = false, elapsed = FileRules.GUARD_FIRST_MS - 1)))
        assertEquals(FileRules.Guard.DONE, guard(own, s = st(started = false, elapsed = FileRules.GUARD_FIRST_MS)))
        // it did open: the app on top before it shows is a wait, until the limit
        assertEquals(FileRules.Guard.WAIT, guard(own, s = st(started = true, elapsed = FileRules.GUARD_FIRST_MS)))
        assertEquals(FileRules.Guard.DONE, guard(own, s = st(started = true, elapsed = FileRules.GUARD_LONGEST_MS)))
    }

    @Test fun anUnknownTopIsCappedAtAMinute() {
        // could not be read (null, or no task): wait, for a minute
        assertEquals(FileRules.Guard.WAIT, guard(null, s = st(seen = true, unknown = 1_000)))
        assertEquals(FileRules.Guard.WAIT, FileRules.guard(emptyList(), own, printing, st(seen = true, unknown = FileRules.GUARD_UNKNOWN_MS - 1)))
        // then the app's focus decides: it has it, done; it does not (something is over it), close
        assertEquals(FileRules.Guard.DONE, guard(null, null, s = st(seen = true, unknown = FileRules.GUARD_UNKNOWN_MS, onTop = true)))
        assertEquals(FileRules.Guard.CLOSE, guard(null, s = st(seen = true, unknown = FileRules.GUARD_UNKNOWN_MS, onTop = false)))
        // the dialog said it is done and the app has the focus: done at once
        assertEquals(FileRules.Guard.DONE, guard(null, s = st(finished = true, unknown = 300, onTop = true)))
        assertEquals(FileRules.Guard.WAIT, guard(null, s = st(finished = true, unknown = 300, onTop = false)))
    }

    @Test fun anotherSitesFileGoesToTheSystemDownloaderOnlyWhenNotLocked() {
        assertTrue(FileRules.systemDownload(locked = false, own = false))
        assertFalse(FileRules.systemDownload(locked = true, own = false))      // a locked tablet fetches it itself: a PDF to print, or nothing
        assertFalse(FileRules.systemDownload(locked = false, own = true))      // the site's own: the app, with the cookie
        assertFalse(FileRules.systemDownload(locked = true, own = true))
    }

    @Test fun saveAsPdfIsClosedInALockedTablet() {
        // the manager's decision: no file stays on a locked tablet, so the file picker that "Save as PDF" opens is not allowed
        val allowed = FileRules.guardAllowed(
            dialogs = listOf("com.android.printspooler"),
            services = listOf("com.android.bips", "com.google.android.documentsui"),          // even if it came back as one
            notAllowed = listOf("com.android.settings", "com.android.vending", "com.android.chrome", "com.android.documentsui"))
        assertEquals(setOf("android", "com.android.printspooler", "com.android.bips"), allowed)
        for (picker in FileRules.FILE_PICKERS) {
            assertEquals(FileRules.Guard.CLOSE, FileRules.guard(listOf(picker), own, allowed, st(seen = true, started = true, elapsed = 3_000)))
        }
        // a print service that is also a browser is not allowed
        assertEquals(setOf("android", "com.android.printspooler"),
            FileRules.guardAllowed(listOf("com.android.printspooler"), listOf("com.android.chrome"), listOf("com.android.chrome")))
    }
}
