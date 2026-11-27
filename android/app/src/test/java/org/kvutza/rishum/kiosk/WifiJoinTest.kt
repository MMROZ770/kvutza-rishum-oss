package org.kvutza.rishum.kiosk

import org.junit.Assert.assertEquals
import org.junit.Test
import org.kvutza.rishum.kiosk.Join.Outcome

/**
 * Round 22 (APK 1.6.1): the picker showed "לא הצלחנו להתחבר" although the tablet joined. The decision now waits for the final
 * state: an error only when the join really failed.
 */
class WifiJoinTest {
    private fun d(connectedId: Int = -1, connectedSsid: String? = null, completed: Boolean = false, elapsed: Long = 3_000,
                  sinceAuthError: Long? = null, startSsid: String? = "Old", pendingId: Int = 7, pendingSsid: String = "New") =
        Join.decide(pendingId, pendingSsid, startSsid, connectedId, connectedSsid, completed, elapsed, sinceAuthError)

    @Test fun anAuthenticationErrorThatAndroidRetriesPastIsNoFailure() {
        // the bug: an error broadcast came, then the next attempt joined; before, the error showed at once
        assertEquals(Outcome.WAIT, d(sinceAuthError = 0))
        assertEquals(Outcome.WAIT, d(sinceAuthError = 5_000))
        assertEquals(Outcome.JOINED, d(connectedId = 7, connectedSsid = "New", completed = true, sinceAuthError = 2_000))
        // a join that is complete wins even after the grace time
        assertEquals(Outcome.JOINED, d(connectedId = 7, connectedSsid = "New", completed = true, sinceAuthError = 20_000))
    }

    @Test fun aWrongPasswordFailsOnceAndroidStopsTrying() {
        assertEquals(Outcome.FAILED, d(sinceAuthError = Join.AUTH_GRACE_MS))
        assertEquals(Outcome.FAILED, d(sinceAuthError = Join.AUTH_GRACE_MS + 1, elapsed = 12_000))
    }

    @Test fun theTimeLimitLooksAtTheStateFirst() {
        assertEquals(Outcome.WAIT, d(elapsed = Join.TIMEOUT_MS - 1))
        // no authentication error by the time limit: only slow (nothing is removed, the new password stays)
        assertEquals(Outcome.SLOW, d(elapsed = Join.TIMEOUT_MS))
        // before, the 25-second timer failed it without looking: a join completed by then is a join
        assertEquals(Outcome.JOINED, d(connectedId = 7, completed = true, elapsed = Join.TIMEOUT_MS + 500))
    }

    @Test fun onlyAnAuthenticationErrorIsAFailureSlowIsNot() {
        // (the user's decision) a wrong password: an authentication error, then no join: the attempt is undone
        assertEquals(Outcome.FAILED, d(elapsed = 12_000, sinceAuthError = Join.AUTH_GRACE_MS))
        // an authentication error seen shortly before the time limit: still a refusal at the limit
        assertEquals(Outcome.FAILED, d(elapsed = Join.TIMEOUT_MS, sinceAuthError = 2_000))
        // the right password but a weak signal: 30 seconds, no error, no join: slow, not failed
        assertEquals(Outcome.SLOW, d(elapsed = Join.TIMEOUT_MS + 5_000, sinceAuthError = null))
        // and a join completed by then is a join
        assertEquals(Outcome.JOINED, d(connectedId = 7, completed = true, elapsed = Join.TIMEOUT_MS + 5_000))
    }

    // ===== the join is followed until its outcome is known, whatever happens to the picker (JoinWatch, JoinTrack) =====

    @Test fun anAuthenticationErrorAfterThePickerClosedStillCounts() {
        // "התחברות" with a wrong password, and the picker closed at once: the follow-up (JoinWatch) is the app's, not the picker's
        val t = JoinTrack(pendingId = 7, pendingSsid = "New", startSsid = "Old", startedAt = 0L)
        assertEquals(Outcome.WAIT, t.check(now = 1_500, connectedId = -1, connectedSsid = null, completed = false))
        org.junit.Assert.assertFalse(t.decided)                     // still listening
        t.authError(now = 2_000)                                    // arrives after the picker closed
        assertEquals(Outcome.WAIT, t.check(now = 6_000, connectedId = -1, connectedSsid = null, completed = false))
        assertEquals(Outcome.FAILED, t.check(now = 10_000, connectedId = -1, connectedSsid = null, completed = false))
        org.junit.Assert.assertTrue(t.decided)                      // the receiver is dropped now
        // once known, later broadcasts change nothing
        t.authError(now = 11_000)
        assertEquals(Outcome.FAILED, t.check(now = 40_000, connectedId = 7, connectedSsid = "New", completed = true))
    }

    @Test fun aMissedAuthenticationErrorWouldLeaveTheWrongPasswordAsSlow() {
        // the review finding: when the error was missed (the picker's receiver gone), the join ended as slow and nothing was undone
        val t = JoinTrack(pendingId = 7, pendingSsid = "New", startSsid = "Old", startedAt = 0L)
        assertEquals(Outcome.SLOW, t.check(now = Join.TIMEOUT_MS, connectedId = -1, connectedSsid = null, completed = false))
    }

    @Test fun aNewPasswordForASavedNetworkTakesAPersonalCode() {
        // (the user's decision) a saved network: the code first, and a warning when its password is unknown to the app
        assertEquals(Replace.Need.CODE, Replace.need(saved = true, passwordKnown = true, authorized = false))
        assertEquals(Replace.Need.WARN_THEN_CODE, Replace.need(saved = true, passwordKnown = false, authorized = false))
        // once the code was given, the attempt goes on
        assertEquals(Replace.Need.NOTHING, Replace.need(saved = true, passwordKnown = false, authorized = true))
        // a network that is not saved: no code, as before
        assertEquals(Replace.Need.NOTHING, Replace.need(saved = false, passwordKnown = false, authorized = false))
    }

    @Test fun inBetweenStatesWait() {
        // associating with the new network: not complete yet
        assertEquals(Outcome.WAIT, d(connectedId = 7, connectedSsid = "New", completed = false))
        // still on the old network
        assertEquals(Outcome.WAIT, d(connectedId = 3, connectedSsid = "Old", completed = true))
        // nothing at all (the old one dropped, the new one not up yet)
        assertEquals(Outcome.WAIT, d())
    }

    @Test fun onTheNameThroughAnotherCopy() {
        // joined, but the password typed here is not known to work (neither kept nor shared)
        assertEquals(Outcome.ON_NETWORK, d(connectedId = 9, connectedSsid = "New", completed = true))
        assertEquals(Outcome.ON_NETWORK, d(connectedId = -1, connectedSsid = "New", completed = true, startSsid = null))
        // typing a new password for the network the tablet is on: its old connection is no proof
        assertEquals(Outcome.WAIT, d(connectedId = 3, connectedSsid = "New", completed = true, startSsid = "New"))
        assertEquals(Outcome.JOINED, d(connectedId = 7, connectedSsid = "New", completed = true, startSsid = "New"))
        // a network id Android refused (-1) never matches by id
        assertEquals(Outcome.WAIT, d(pendingId = -1, connectedId = -1, completed = true, connectedSsid = "Other"))
    }

    // ===== a failed join undoes only what that attempt added (the tablets test: the wrong password stayed saved) =====

    @Test fun aFailedTypedPasswordRemovesOnlyTheNetworkThisAttemptAdded() {
        // a network that was not saved: the one added with the wrong password goes, nothing else
        assertEquals(JoinCleanup.Plan(remove = 42, restore = false), JoinCleanup.afterFailure(42, setOf(3, 5), replacedName = false, knownBefore = false))
    }

    @Test fun aSavedNetworkThatWasOnlySwitchedToStays() {
        // no addNetwork in this attempt: nothing is removed (the tap offers "החלפת סיסמה" next time)
        assertEquals(JoinCleanup.Plan(null, false), JoinCleanup.afterFailure(null, setOf(3, 5), replacedName = false, knownBefore = false))
        assertEquals(JoinCleanup.Plan(null, false), JoinCleanup.afterFailure(-1, setOf(3, 5), replacedName = false, knownBefore = false))
    }

    @Test fun aNetworkSavedBeforeIsNeverRemoved() {
        // Android updated a saved network in place and gave its old id back: it is not this attempt's to remove
        assertEquals(JoinCleanup.Plan(null, false), JoinCleanup.afterFailure(5, setOf(3, 5), replacedName = true, knownBefore = true))
    }

    @Test fun aReplacedNetworkComesBackWhenItsPasswordIsKnown() {
        // typed over a saved network whose password the app knew (typed here before, or shared): the new one goes, the old returns
        assertEquals(JoinCleanup.Plan(remove = 42, restore = true), JoinCleanup.afterFailure(42, setOf(3, 5), replacedName = true, knownBefore = true))
        // saved in Android's settings (password unknown): it cannot be put back; only the failed one goes
        assertEquals(JoinCleanup.Plan(remove = 42, restore = false), JoinCleanup.afterFailure(42, setOf(3, 5), replacedName = true, knownBefore = false))
    }

    // ===== "failed lately": a join that works clears it, whatever made it (7F42 in the tablets test stayed marked for a week) =====

    @Test fun aJoinThatWorksClearsTheFailedMark() {
        val day = 86_400_000L
        var map = org.json.JSONObject()
        map = WifiFailures.mark(map, "7F42", 10 * day)
        map = WifiFailures.mark(map, "Hall", 10 * day)
        org.junit.Assert.assertTrue(WifiFailures.marked(map, "7F42", 10 * day + 1))
        // Android rejoined 7F42 by itself: its mark goes, the other stays
        map = WifiFailures.cleared(map, "7F42")!!
        org.junit.Assert.assertFalse(WifiFailures.marked(map, "7F42", 10 * day + 2))
        org.junit.Assert.assertTrue(WifiFailures.marked(map, "Hall", 10 * day + 2))
        // a network with no mark: nothing to write
        org.junit.Assert.assertNull(WifiFailures.cleared(map, "7F42"))
        // a mark lasts a week
        org.junit.Assert.assertFalse(WifiFailures.marked(map, "Hall", 10 * day + WifiFailures.KEEP_MS))
        org.junit.Assert.assertFalse(WifiFailures.marked(map, "Nowhere", 10 * day))
    }

    // ===== APK 1.6.2: one join at a time (JoinGate): a second pick no longer drops the first one without its cleanup =====

    @Test fun aSecondJoinWaitsUntilTheFirstIsDecided() {
        org.junit.Assert.assertTrue(JoinGate.mayStart(null))                     // nothing under way
        val first = JoinTrack(7, "Hall", "Old", startedAt = 0)
        org.junit.Assert.assertFalse(JoinGate.mayStart(first))                   // undecided: a new join is refused (the picker says so)
        // an authentication error of the first is still its own: it is decided as failed, and its cleanup runs
        first.authError(1_000)
        assertEquals(Outcome.WAIT, first.check(5_000, -1, null, false))
        org.junit.Assert.assertFalse(JoinGate.mayStart(first))
        assertEquals(Outcome.FAILED, first.check(1_000 + Join.AUTH_GRACE_MS, -1, null, false))
        org.junit.Assert.assertTrue(JoinGate.mayStart(first))                    // decided: the next one may start
        // a slow one is decided at the time limit at the latest, so the picker is never held for longer
        val slow = JoinTrack(8, "Far", "Old", startedAt = 0)
        assertEquals(Outcome.WAIT, slow.check(Join.TIMEOUT_MS - 1, -1, null, false))
        org.junit.Assert.assertFalse(JoinGate.mayStart(slow))
        assertEquals(Outcome.SLOW, slow.check(Join.TIMEOUT_MS, -1, null, false))
        org.junit.Assert.assertTrue(JoinGate.mayStart(slow))
        // once decided, a late error of it changes nothing
        slow.authError(Join.TIMEOUT_MS + 1)
        assertEquals(Outcome.SLOW, slow.check(Join.TIMEOUT_MS + Join.AUTH_GRACE_MS + 1, -1, null, false))
    }
}
