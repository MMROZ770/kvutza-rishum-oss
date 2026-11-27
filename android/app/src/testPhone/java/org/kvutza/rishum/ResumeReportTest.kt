package org.kvutza.rishum

import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * APK 1.7.0 (the S24 test): a phone revoked on the site went on working for 12 minutes, until it was opened again. It now reports
 * as it comes to the screen, when more than 5 minutes passed since the last report the server took (ResumeReport).
 */
class ResumeReportTest {
    private val min = 60_000L
    private val now = 1_800_000_000_000L

    @Test fun onlyAfterFiveMinutes() {
        assertFalse(ResumeReportRule.due(now, reportedAt = now - 1 * min, triedAt = 0))       // a minute ago: no
        assertFalse(ResumeReportRule.due(now, reportedAt = now - 5 * min, triedAt = 0))       // exactly 5 minutes: not more than 5
        assertTrue(ResumeReportRule.due(now, reportedAt = now - 5 * min - 1, triedAt = 0))    // more than 5 minutes: yes
        assertTrue(ResumeReportRule.due(now, reportedAt = now - 40 * min, triedAt = 0))
    }

    @Test fun neverReportedOrAClockThatWentBack() {
        assertTrue(ResumeReportRule.due(now, reportedAt = 0, triedAt = 0))                    // never (a new install, after a wipe)
        assertTrue(ResumeReportRule.due(now, reportedAt = now + 10 * min, triedAt = 0))       // the clock went back: not "just now" for ever
    }

    /** a try that got no answer is not repeated on every return to the app: once a minute at most */
    @Test fun aFailedTryIsNotRepeatedAtEveryReturn() {
        val old = now - 30 * min
        assertFalse(ResumeReportRule.due(now, reportedAt = old, triedAt = now - 10_000))
        assertFalse(ResumeReportRule.due(now, reportedAt = old, triedAt = now - ResumeReportRule.RETRY_MS + 1))
        assertTrue(ResumeReportRule.due(now, reportedAt = old, triedAt = now - ResumeReportRule.RETRY_MS))
        assertTrue(ResumeReportRule.due(now, reportedAt = old, triedAt = now + min))          // the clock went back
        // a report the server took a moment ago: nothing, whenever the last try was
        assertFalse(ResumeReportRule.due(now, reportedAt = now - min, triedAt = now - 10 * min))
    }

    /** the wipe message stays until "הבנתי": kept, and shown on every screen that does not show it already (WipeNotice) */
    @Test fun theWipeMessageStaysUntilUnderstood() {
        val text = "המכשיר הזה בוטל במערכת, ולכן הנתונים שנשמרו בו נמחקו, כולל 3 רישומים שלא נשלחו. אפשר לרשום את המכשיר מחדש."
        assertEquals(text, WipeNoticeRule.toShow(text, showingHere = false))                  // the whole text, as worded
        assertNull(WipeNoticeRule.toShow(text, showingHere = true))                            // this screen shows it already
        assertNull(WipeNoticeRule.toShow(null, showingHere = false))                           // "הבנתי" was pressed (or nothing was wiped)
        assertNull(WipeNoticeRule.toShow("  ", showingHere = false))
    }
}
