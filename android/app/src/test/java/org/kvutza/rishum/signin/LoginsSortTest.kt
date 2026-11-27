package org.kvutza.rishum.signin

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Round 22 (APK 1.6.1, the user): the code screen lists the names in Hebrew alphabetical order, by the full name exactly as in
 * the user's settings (not by family name). Invented names.
 */
class LoginsSortTest {
    private fun login(id: String, name: String) = SavedLogin(id = id, userId = "u-$id", name = name, sessionId = "s-$id", cookieName = "rishum",
        cookie = "c", me = null, code = null, codeAt = null, idleMinutes = 0)

    private val expected = listOf(
        "Test User",                 // Latin letters before Hebrew, as Android's Hebrew order has them
        "אהרן לוין",                 // by the first word: א before ב, although כ (כץ) comes before ל (לוין)
        "בנימין כץ",
        "דוד אלון",                  // a space before a letter: "דוד אלון" before "דודי"
        "דודי גרין",
        "מ\"מ ברג",                  // a quote mark before letters
        "מנחם גולד",
        "מני רוזן",
        "משה זלמן פרץ",
        "צבי הירש",
    )

    @Test fun byTheFullNameInHebrewOrder() {
        val shuffled = listOf(5, 9, 0, 3, 7, 1, 8, 2, 6, 4).map { login("id$it", expected[it]) }
        assertEquals(expected, Logins.sorted(shuffled).map { it.name })
        // the same order whatever order they arrived in (from the server, from the encrypted copy offline)
        assertEquals(expected, Logins.sorted(shuffled.reversed()).map { it.name })
    }

    @Test fun aSearchKeepsTheOrder() {
        val all = Logins.sorted(expected.mapIndexed { i, n -> login("id$i", n) }.shuffled(java.util.Random(7)))
        val found = all.filter { it.name.contains("מ") }.map { it.name }
        assertEquals(expected.filter { it.contains("מ") }, found)
    }

    @Test fun theSameNameTwiceStaysInOneOrder() {
        val a = login("a", "יוסף כהן")
        val b = login("b", "יוסף כהן")
        assertEquals(listOf("a", "b"), Logins.sorted(listOf(b, a)).map { it.id })
        assertEquals(listOf("a", "b"), Logins.sorted(listOf(a, b)).map { it.id })
    }
}
