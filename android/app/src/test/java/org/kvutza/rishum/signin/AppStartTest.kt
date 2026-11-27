package org.kvutza.rishum.signin

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Round 22 (APK 1.6.1, the user's decision): a restart of the app signs out on a tablet (shared), not on a phone (personal). */
class AppStartTest {
    @Test fun aRestartSignsOutOnlyOnATablet() {
        assertTrue(AppStart.signsOut(phone = false))
        assertFalse(AppStart.signsOut(phone = true))
    }

    @Test fun thePhoneCountsIdleTimeFromTheLastTouchBeforeTheRestart() {
        // the process starts again with no touch in memory: the one kept when the app left the screen counts
        assertEquals(1_000L, AppStart.lastTouch(phone = true, inMemory = 0L, saved = 1_000L))
        // a touch already in this process is newer
        assertEquals(5_000L, AppStart.lastTouch(phone = true, inMemory = 5_000L, saved = 1_000L))
        // a tablet signs out at every start: nothing kept
        assertEquals(0L, AppStart.lastTouch(phone = false, inMemory = 0L, saved = 1_000L))
    }

    @Test fun aNewScreenOfTheAppShowsTheCodeScreenWhenNobodyIsIn() {
        // the tablets test: after an install Android opened the home screen again, and the new screen showed the site's page
        assertTrue(AppStart.gateOnNewScreen(enabled = true, accounts = 8, signedIn = false, choosingOther = false))
        // someone is in (a registrar from the list, or through the site): no code screen
        assertFalse(AppStart.gateOnNewScreen(enabled = true, accounts = 8, signedIn = true, choosingOther = false))
        // "כניסה עם קוד חד־פעמי" opened the site's page on purpose
        assertFalse(AppStart.gateOnNewScreen(enabled = true, accounts = 8, signedIn = false, choosingOther = true))
        // no accounts with a code (a phone not trusted yet), or not a managed tablet: the site's own sign-in
        assertFalse(AppStart.gateOnNewScreen(enabled = true, accounts = 0, signedIn = false, choosingOther = false))
        assertFalse(AppStart.gateOnNewScreen(enabled = false, accounts = 8, signedIn = false, choosingOther = false))
    }

    @Test fun thePhoneChecksTheIdleTimeTheMomentItComesBack() {
        assertTrue(AppStart.checkIdleOnResume(phone = true))
        assertFalse(AppStart.checkIdleOnResume(phone = false))          // a tablet: no change
        val min = 60_000L
        val lastTouch = 1_000_000L
        // back after the idle time (10 minutes): checked before the first touch, so it locks
        assertTrue(AppStart.idleExpired(now = lastTouch + 11 * min, lastTouch = lastTouch, lastUnlockAt = 0L, idleMinutes = 10))
        // the bug: a touch first would have moved the last touch, and nothing locked
        assertFalse(AppStart.idleExpired(now = lastTouch + 11 * min, lastTouch = lastTouch + 11 * min, lastUnlockAt = 0L, idleMinutes = 10))
        // back within the idle time: no lock
        assertFalse(AppStart.idleExpired(now = lastTouch + 9 * min, lastTouch = lastTouch, lastUnlockAt = 0L, idleMinutes = 10))
        // a sign-in with the code after the last touch counts from the sign-in
        assertFalse(AppStart.idleExpired(now = lastTouch + 11 * min, lastTouch = lastTouch, lastUnlockAt = lastTouch + 5 * min, idleMinutes = 10))
        // no idle time set: never
        assertFalse(AppStart.idleExpired(now = lastTouch + 1_000 * min, lastTouch = lastTouch, lastUnlockAt = 0L, idleMinutes = 0))
    }

    /** 24.11, the manager's decision: on a phone that holds the list, "חזרה למסך הקוד בטלפון" holds for whoever is in */
    @Test fun someoneInThroughTheSiteOnAPhoneWithAListGoesByThePhonesSetting() {
        val accounts = listOf(720, 720, 720)        // the server gives every account on a phone the phone's setting
        // the phone's setting for the device, from the server (the list or a report): it wins
        assertEquals(30, AppStart.siteIdleMinutes(phone = true, siteUserIn = true, accounts = accounts, setting = 30))
        assertEquals(0, AppStart.siteIdleMinutes(phone = true, siteUserIn = true, accounts = accounts, setting = 0))   // only on "יציאה"
        // not heard yet (just updated, before the first report): the accounts' own
        assertEquals(720, AppStart.siteIdleMinutes(phone = true, siteUserIn = true, accounts = accounts, setting = -1))
        assertEquals(240, AppStart.siteIdleMinutes(phone = true, siteUserIn = true, accounts = listOf(60, 240), setting = -1))
        // nothing to check: a phone without a list (an ordinary app), nobody in through the site, or a tablet (no change there)
        assertNull(AppStart.siteIdleMinutes(phone = true, siteUserIn = true, accounts = emptyList(), setting = 30))
        assertNull(AppStart.siteIdleMinutes(phone = true, siteUserIn = false, accounts = accounts, setting = 30))
        assertNull(AppStart.siteIdleMinutes(phone = false, siteUserIn = true, accounts = accounts, setting = 30))

        // in with a one-time code, 30 minutes set: back to the code screen after 30 minutes without a touch (lockDown); the server
        // and the page go by the same 30 minutes once his session is bound to the phone
        val min = 60_000L
        val lastTouch = 5_000_000L
        val minutes = AppStart.siteIdleMinutes(phone = true, siteUserIn = true, accounts = accounts, setting = 30)!!
        assertFalse(AppStart.idleExpired(now = lastTouch + 29 * min, lastTouch = lastTouch, lastUnlockAt = 0L, idleMinutes = minutes))
        assertTrue(AppStart.idleExpired(now = lastTouch + 31 * min, lastTouch = lastTouch, lastUnlockAt = 0L, idleMinutes = minutes))
        // 12 hours (the default, the user's decision): still in after the site's hour, back to the code screen after 12 hours
        val day = AppStart.siteIdleMinutes(phone = true, siteUserIn = true, accounts = accounts, setting = 720)!!
        assertFalse(AppStart.idleExpired(now = lastTouch + 61 * min, lastTouch = lastTouch, lastUnlockAt = 0L, idleMinutes = day))
        assertTrue(AppStart.idleExpired(now = lastTouch + 721 * min, lastTouch = lastTouch, lastUnlockAt = 0L, idleMinutes = day))
    }

    @Test fun afterASignInThroughTheSiteASignOutShowsTheCodeScreen() {
        // "כניסה עם קוד חד־פעמי" opened the site's sign-in page on purpose: a sign-out on the way does not cover it with the code screen
        assertFalse(AppStart.gateOnSignOut(enabled = true, accounts = 5, choosingOther = true))
        // signed in with the one-time code: the page's /api/me ends choosingOther (Signin.onAccount, any account), so when he is
        // signed out later (the idle time, "יציאה", a session that ended) the code screen comes back, not the site's sign-in page
        assertTrue(AppStart.gateOnSignOut(enabled = true, accounts = 5, choosingOther = false))
        // no accounts with a code (a phone without a list), or the tablet edition on a tablet not managed: the site's own page
        assertFalse(AppStart.gateOnSignOut(enabled = true, accounts = 0, choosingOther = false))
        assertFalse(AppStart.gateOnSignOut(enabled = false, accounts = 5, choosingOther = false))
        // a new screen of the app after that sign-out: the code screen as well (nobody in, choosingOther over)
        assertTrue(AppStart.gateOnNewScreen(enabled = true, accounts = 5, signedIn = false, choosingOther = false))
    }

    /**
     * The review (24.11): lockDown while the page was still loading (Android had ended the process) reloaded it instead of the
     * page's showLogin, so the saved user was not deleted, and offline he came back behind the code screen. Now signinState() says
     * signedIn wherever lockDown works, and the page drops its saved user on a false (public/app.mjs, appSaysNobodyIn).
     */
    @Test fun signinStateSaysWhoIsInWhereverLockDownWorks() {
        assertTrue(AppStart.reportsSignedIn(enabled = true, phone = true, accounts = 3))      // a phone with a list
        assertTrue(AppStart.reportsSignedIn(enabled = true, phone = false, accounts = 3))     // a managed tablet
        assertTrue(AppStart.reportsSignedIn(enabled = true, phone = false, accounts = 0))     // a managed tablet with nobody yet (it locks on start)
        // a phone without a list: an ordinary app, nobody is signed out there, so the page keeps its saved user
        assertFalse(AppStart.reportsSignedIn(enabled = true, phone = true, accounts = 0))
        // the tablet edition on a tablet that is not managed
        assertFalse(AppStart.reportsSignedIn(enabled = false, phone = false, accounts = 0))
    }

    /** the user (24.11): the phone binds its session by sha256 of the cookie, the same hex the server keeps (sessions.key_hash) */
    @Test fun theSessionHashIsTheServersKeyHash() {
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", AppStart.keyHash("abc"))
        // a key in base64url, as the server makes them: the same as node's createHash('sha256').update(k).digest('hex')
        assertEquals("4c678ac06e889b0484cc01f5547eb0bd5a0d28ebceaa7ab6387185e94ca82900", AppStart.keyHash("k-Ab_12"))
    }
}
