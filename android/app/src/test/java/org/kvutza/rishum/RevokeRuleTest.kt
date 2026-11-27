package org.kvutza.rishum

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.kvutza.rishum.RevokeRule.Step as S
import org.kvutza.rishum.RevokeRule.Wait as W

/** APK 1.6.2: a revoked device deletes its local data only on an explicit "revoked" from the server (Revoked.kt) */
class RevokeRuleTest {
    @Test fun onlyAnExplicitRevokedCounts() {
        // what the server answers a revoked device (src/android.mjs)
        assertTrue(RevokeRule.isRevoked(200, """{"known":true,"revoked":true,"kiosk":"locked","serverTime":"2026-11-23T20:00:00.000Z"}"""))
        assertTrue(RevokeRule.isRevoked(200, """{"known":true,"revoked":true,"wipeLogged":true}"""))
        // no connection, a session that ended, a refusal, a server error: nothing is deleted
        assertFalse(RevokeRule.isRevoked(0, null))
        assertFalse(RevokeRule.isRevoked(401, """{"known":true,"revoked":true}"""))
        assertFalse(RevokeRule.isRevoked(403, """{"known":true,"revoked":true}"""))
        assertFalse(RevokeRule.isRevoked(500, """{"known":true,"revoked":true}"""))
        assertFalse(RevokeRule.isRevoked(503, null))
        // an ordinary answer, an unknown device (deleted, not revoked), a report the server did not accept
        assertFalse(RevokeRule.isRevoked(200, """{"known":true,"signed":true,"kiosk":"locked"}"""))
        assertFalse(RevokeRule.isRevoked(200, """{"known":false,"kiosk":"locked"}"""))
        assertFalse(RevokeRule.isRevoked(200, """{"known":true,"signed":false,"needKey":true}"""))
        // not real booleans, or not JSON at all (a captive portal's page)
        assertFalse(RevokeRule.isRevoked(200, """{"known":true,"revoked":"true"}"""))
        assertFalse(RevokeRule.isRevoked(200, """{"known":"yes","revoked":true}"""))
        assertFalse(RevokeRule.isRevoked(200, """{"revoked":true}"""))
        assertFalse(RevokeRule.isRevoked(200, "<html>login</html>"))
        assertFalse(RevokeRule.isRevoked(200, ""))
    }

    @Test fun theLossIsReportedBeforeTheDataGoes() {
        val day = RevokeRule.WIPE_ANYWAY_MS
        // the report of what is lost was taken (any 200): the data goes
        assertTrue(RevokeRule.wipeNow(200, firstSeenAt = 1_000, now = 2_000))
        // not taken (no connection, an error): kept for the next report...
        assertFalse(RevokeRule.wipeNow(0, firstSeenAt = 1_000, now = 2_000))
        assertFalse(RevokeRule.wipeNow(500, firstSeenAt = 1_000, now = 1_000 + day - 1))
        // ...for a day at most since "revoked" was first heard
        assertTrue(RevokeRule.wipeNow(0, firstSeenAt = 1_000, now = 1_000 + day))
        assertFalse(RevokeRule.wipeNow(0, firstSeenAt = 0, now = 10 * day))
    }

    /** the user's decision: what waits is sent first (the server still takes a mark signed before the revocation), then deleted */
    @Test fun theQueueIsSentBeforeTheWipe() {
        val minute = RevokeRule.SEND_FIRST_MS
        // marks wait, the network is there: the wipe waits for them...
        assertNull(RevokeRule.waitOutcome(waiting = 3, elapsedMs = 0, offlineMs = 0))
        assertNull(RevokeRule.waitOutcome(waiting = 1, elapsedMs = minute - 1, offlineMs = 0))
        // ...until nothing waits (sent; a mark the server refused is not waiting), or a minute at most
        assertEquals(W.SENT, RevokeRule.waitOutcome(waiting = 0, elapsedMs = 1_500, offlineMs = 0))
        assertEquals(W.TIME_UP, RevokeRule.waitOutcome(waiting = 2, elapsedMs = minute, offlineMs = 0))
        // nothing waited to begin with: no wait at all
        assertEquals(W.SENT, RevokeRule.waitOutcome(waiting = 0, elapsedMs = 0, offlineMs = 0))
        // no network: not a minute of waiting for nothing; a moment's drop (a Wi-Fi switch) does not end it
        assertNull(RevokeRule.waitOutcome(waiting = 2, elapsedMs = 3_000, offlineMs = RevokeRule.OFFLINE_MS - 1))
        assertEquals(W.OFFLINE, RevokeRule.waitOutcome(waiting = 2, elapsedMs = 6_000, offlineMs = RevokeRule.OFFLINE_MS))
        // the minute ran out while offline: offline (nothing is reported then)
        assertEquals(W.OFFLINE, RevokeRule.waitOutcome(waiting = 2, elapsedMs = minute, offlineMs = 8_000))
        assertTrue(RevokeRule.OFFLINE_MS < minute)
    }

    /**
     * Review finding: the wait ended without a network and the wipe report went out at once; a network back that very moment took
     * it (200) and the queue was deleted unsent. Now nothing is reported or deleted in that round, but for the one-day safety net.
     */
    @Test fun noNetworkMeansNothingIsDeletedThisRound() {
        val day = RevokeRule.WIPE_ANYWAY_MS
        // sent, or the minute is up with the network there: the report (then the wipe, if it is taken)
        assertEquals(S.REPORT, RevokeRule.afterWait(RevokeRule.Wait.SENT, firstSeenAt = 1_000, now = 2_000))
        assertEquals(S.REPORT, RevokeRule.afterWait(RevokeRule.Wait.TIME_UP, firstSeenAt = 1_000, now = 62_000))
        // no network: no report, no wipe; the next report with a network starts over, sending first
        assertEquals(S.LATER, RevokeRule.afterWait(RevokeRule.Wait.OFFLINE, firstSeenAt = 1_000, now = 7_000))
        assertEquals(S.LATER, RevokeRule.afterWait(RevokeRule.Wait.OFFLINE, firstSeenAt = 1_000, now = 1_000 + day - 1))
        // a day since "revoked" was first heard: the data goes without the report (a lost device must not keep it for ever)
        assertEquals(S.WIPE_UNREPORTED, RevokeRule.afterWait(RevokeRule.Wait.OFFLINE, firstSeenAt = 1_000, now = 1_000 + day))
        assertEquals(S.LATER, RevokeRule.afterWait(RevokeRule.Wait.OFFLINE, firstSeenAt = 0, now = 10 * day))
    }

    /** review finding: the id was marked wiped before the page's data was gone; a process that died then kept it for ever */
    @Test fun aWipeCutShortStartsAgain() {
        // begun: marked at once, with the number lost (for the message when it ends)
        val marker = RevokeRule.wipingMarker("dev-a", 3)
        assertEquals(RevokeRule.WipeMark("dev-a", 3, 1), RevokeRule.parseWiping(marker))
        // while it runs (or after the process died in it): the page cannot hand the id back, and a report about it starts nothing...
        assertTrue(RevokeRule.isWiped(gone = "", wiping = marker, deviceId = "dev-a"))
        assertFalse(RevokeRule.isWiped(gone = "", wiping = marker, deviceId = "dev-b"))
        // ...and the next report (or start) goes on with it (resumeCutWipe): only its end puts the id in the list and clears the marker
        assertNotNull(RevokeRule.parseWiping(marker))
        assertTrue(RevokeRule.isWiped(gone = RevokeRule.remember("", "dev-a"), wiping = null, deviceId = "dev-a"))
        // nothing begun, or a broken marker: nothing to go on with (a marker from before the try count: the first try)
        assertNull(RevokeRule.parseWiping(null))
        assertNull(RevokeRule.parseWiping(""))
        assertNull(RevokeRule.parseWiping("|4"))
        assertEquals(RevokeRule.WipeMark("dev-a", 0, 1), RevokeRule.parseWiping("dev-a|x"))
        assertFalse(RevokeRule.isWiped(gone = null, wiping = null, deviceId = ""))
    }

    /** review finding: an exception in the middle left the wipe open until the next start (weeks, in a kiosk). Now the next report */
    @Test fun aPartThatThrowsIsTriedAgainAFewTimes() {
        // every part went: done (the "deleted" message), on any try
        assertEquals(RevokeRule.WipeEnd.DONE, RevokeRule.wipeEnd(whole = true, tries = 1))
        assertEquals(RevokeRule.WipeEnd.DONE, RevokeRule.wipeEnd(whole = true, tries = RevokeRule.MAX_TRIES))
        // a part threw (or the cookie manager was silent): open, tried again with the next report...
        assertEquals(RevokeRule.WipeEnd.AGAIN, RevokeRule.wipeEnd(whole = false, tries = 1))
        assertEquals(RevokeRule.WipeMark("dev-a", 2, 2), RevokeRule.parseWiping(RevokeRule.wipingMarker("dev-a", 2, 2)))
        assertEquals(RevokeRule.WipeEnd.AGAIN, RevokeRule.wipeEnd(whole = false, tries = RevokeRule.MAX_TRIES - 1))
        // ...but not for ever: after the last try it is over unfinished (APK 1.7.0: not "done" with the "deleted" message)
        assertEquals(RevokeRule.WipeEnd.INCOMPLETE, RevokeRule.wipeEnd(whole = false, tries = RevokeRule.MAX_TRIES))
    }

    /**
     * APK 1.7.0, review finding: the limit was checked only at the end of a try, so a try the process died in every time started
     * again for ever. Each try is counted as it begins; once MAX_TRIES began, no more.
     */
    @Test fun triesAreCountedAsTheyBegin() {
        assertEquals(1, RevokeRule.nextTry(0))                          // the first try
        assertEquals(2, RevokeRule.nextTry(1))                          // the process died in the first (or it ended open)
        assertEquals(RevokeRule.MAX_TRIES, RevokeRule.nextTry(RevokeRule.MAX_TRIES - 1))
        assertNull(RevokeRule.nextTry(RevokeRule.MAX_TRIES))            // three began and none finished: over unfinished
        assertNull(RevokeRule.nextTry(RevokeRule.MAX_TRIES + 5))
        assertEquals(1, RevokeRule.nextTry(-1))                         // a broken count: the first try
        // the count is in the marker written at the start of each try: a try the process died in is counted all the same
        var begun = 0
        repeat(RevokeRule.MAX_TRIES) {
            val t = RevokeRule.nextTry(begun)!!
            begun = RevokeRule.parseWiping(RevokeRule.wipingMarker("dev-a", 4, t))!!.tries      // the process dies here, every time
        }
        assertNull(RevokeRule.nextTry(begun))
        // the marker of a wipe over unfinished, kept until the server hears of it, keeps the id and the number lost
        assertEquals(RevokeRule.WipeMark("dev-a", 4, 1), RevokeRule.parseWiping(RevokeRule.wipingMarker("dev-a", 4)))
    }

    /** a weak network makes the wait long: a device registered again meanwhile (a new number) is not wiped */
    @Test fun aNewRegistrationMeanwhileIsNotWiped() {
        assertTrue(RevokeRule.sameDevice(current = "dev-old", revoked = "dev-old"))     // still the revoked one
        assertTrue(RevokeRule.sameDevice(current = "", revoked = "dev-old"))            // the page dropped it (its /api/me said "revoked")
        assertTrue(RevokeRule.sameDevice(current = null, revoked = "dev-old"))
        assertFalse(RevokeRule.sameDevice(current = "dev-new", revoked = "dev-old"))    // registered again: the new one stays
        // the old id is remembered once, with the last 20 kept
        assertEquals("a,b,dev-old", RevokeRule.remember("a,dev-old,b", "dev-old"))
        assertEquals("dev-old", RevokeRule.remember("", "dev-old"))
        assertEquals(20, RevokeRule.remember((1..25).joinToString(",") { "d$it" }, "x").split(',').size)
    }

    /** "revoked" heard for an older registration does not make a later revocation delete at once, without its own report */
    @Test fun aLaterRevocationWaitsForItsOwnReport() {
        val day = RevokeRule.WIPE_ANYWAY_MS
        // the same id heard again: the first time is kept (the day counts from it)
        assertEquals(1_000L, RevokeRule.firstSeen(seenId = "dev-a", seenAt = 1_000, deviceId = "dev-a", now = 5_000))
        // a day ago for dev-a (registered again since as dev-b, revoked now): dev-b starts afresh, so a failed report deletes nothing
        val first = RevokeRule.firstSeen(seenId = "dev-a", seenAt = 1_000, deviceId = "dev-b", now = 1_000 + 2 * day)
        assertEquals(1_000 + 2 * day, first)
        assertFalse(RevokeRule.wipeNow(0, firstSeenAt = first, now = first + 1))
        // nothing kept (or reset by an ordinary answer: Revoked.inUse): now
        assertEquals(7_000L, RevokeRule.firstSeen(seenId = null, seenAt = 0, deviceId = "dev-a", now = 7_000))
        assertEquals(7_000L, RevokeRule.firstSeen(seenId = "dev-a", seenAt = 0, deviceId = "dev-a", now = 7_000))
    }
}

/** APK 1.6.2: the notification is posted only when what it shows changes (it was posted again on every report of the page) */
class NoteKeyTest {
    private fun s(waiting: Int = 1, done: Int = 0, total: Int = 0, tone: String = "offline", online: Boolean = false, at: Long = 0, title: String = "רישום במצב אופליין") =
        SyncStatus(title, "$waiting רישומים ממתינים לחיבור.", tone, waiting, waiting, done, total, online, null, at)

    @Test fun theSameStateEveryFewSecondsIsOneNotification() {
        // the page's live channel reports every few seconds: only the time differs
        assertEquals(NoteKey.of(s(at = 1_000), "x"), NoteKey.of(s(at = 5_000), "x"))
    }

    @Test fun whatTheNotificationShowsChangesIt() {
        val base = NoteKey.of(s(), "1 רישומים ממתינים")
        assertNotEquals(base, NoteKey.of(s(waiting = 2), "1 רישומים ממתינים"))          // the number on the icon
        assertNotEquals(base, NoteKey.of(s(), "2 רישומים ממתינים"))                     // the line
        assertNotEquals(base, NoteKey.of(s(tone = "error"), "1 רישומים ממתינים"))        // the icon
        assertNotEquals(base, NoteKey.of(s(online = true), "1 רישומים ממתינים"))         // "שליחה עכשיו" offered
        assertNotEquals(base, NoteKey.of(s(title = "שגיאה"), "1 רישומים ממתינים"))
        // sending: the progress
        val a = NoteKey.of(s(waiting = 5, done = 1, total = 5, tone = "busy", online = true), "l")
        assertNotEquals(a, NoteKey.of(s(waiting = 5, done = 2, total = 5, tone = "busy", online = true), "l"))
    }
}
