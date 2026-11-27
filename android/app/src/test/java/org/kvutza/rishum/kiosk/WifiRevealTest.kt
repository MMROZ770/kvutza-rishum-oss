package org.kvutza.rishum.kiosk

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.kvutza.rishum.signin.Logins

/**
 * Round 22, deploy 7 (APK 1.6.1): the personal code checked offline (as the code screen does), the passwords the tablet knows,
 * and the log of who was shown a password, as it goes to the server (report.wifiReveals) and leaves once the server took it.
 */
class WifiRevealTest {
    // made by the server's own hashCode (src/tablet-signin.mjs): PBKDF2-SHA256, the salt as text, 120,000 rounds, hex
    private val salt = "9f2c4b7e1a3d5f60718293a4b5c6d7e8"
    private val code = JSONObject().put("salt", salt).put("iterations", 120_000)
        .put("hash", "3f3889a6531099146b526b9b2b0ed1a157be4d87d2bca25ea62bbec326b1450b")

    @Test fun personalCodeRightAndWrong() {
        assertTrue(Logins.check(code, "482915"))
        assertFalse(Logins.check(code, "482916"))
        assertFalse(Logins.check(code, ""))
        assertFalse(Logins.check(null, "482915"))
        // leading zeros count: "0042" is not "42"
        val zeros = JSONObject().put("salt", salt).put("iterations", 120_000).put("hash", "269631edce74f0fc3d3b16ad00bebd0b504ed8136e4fc05d3379455ab59bba1b")
        assertTrue(Logins.check(zeros, "0042"))
        assertFalse(Logins.check(zeros, "42"))
        // no salt or no hash: never a match
        assertFalse(Logins.check(JSONObject().put("hash", code.getString("hash")), "482915"))
        assertFalse(Logins.check(JSONObject().put("salt", salt), "482915"))
    }

    @Test fun logEntryShape() {
        val e = RevealLog.entry("id-1", "Yeshiva 770", "u-7", "l-3", "משה כהן", 1_795_000_000_123L)
        assertEquals(setOf("id", "ssid", "userId", "loginId", "name", "at"), e.keys().asSequence().toSet())
        assertEquals("Yeshiva 770", e.getString("ssid"))
        assertEquals("u-7", e.getString("userId"))
        assertEquals("l-3", e.getString("loginId"))
        assertEquals("משה כהן", e.getString("name"))
        assertEquals("2026-11-18T11:06:40.123Z", e.getString("at"))
    }

    @Test fun logGoesOutInBatchesAndLeavesOnlyWhenTaken() {
        var log = JSONArray()
        for (i in 1..60) log = RevealLog.add(log, RevealLog.entry("id-$i", "net", "u", "l", "n", i * 1000L))
        val first = RevealLog.batch(log)
        assertEquals(RevealLog.REPORT_BATCH, first.length())
        assertEquals("id-1", first.getJSONObject(0).getString("id"))          // the oldest first
        // the server kept the first batch: only those leave
        val taken = JSONArray().apply { for (i in 0 until first.length()) put(first.getJSONObject(i).getString("id")) }
        log = RevealLog.without(log, taken)
        assertEquals(10, log.length())
        assertEquals("id-51", log.getJSONObject(0).getString("id"))
        // an answer with other ids (or none of ours) removes nothing
        assertEquals(10, RevealLog.without(log, JSONArray().put("id-1").put("nope").put("")).length())
        // an entry added while a report was on its way stays until the server lists it
        log = RevealLog.add(log, RevealLog.entry("id-61", "net", "u", "l", "n", 61_000L))
        log = RevealLog.without(log, JSONArray().apply { for (i in 51..60) put("id-$i") })
        assertEquals(1, log.length())
        assertEquals("id-61", log.getJSONObject(0).getString("id"))
        assertEquals(0, RevealLog.without(log, JSONArray().put("id-61")).length())
    }

    @Test fun logKeepsTheNewestWhenTheServerNeverTakesIt() {
        var log = JSONArray()
        for (i in 1..(RevealLog.MAX_LOG + 25)) log = RevealLog.add(log, RevealLog.entry("id-$i", "net", "u", "l", "n", i.toLong()))
        assertEquals(RevealLog.MAX_LOG, log.length())
        assertEquals("id-26", log.getJSONObject(0).getString("id"))
        assertEquals("id-${RevealLog.MAX_LOG + 25}", log.getJSONObject(log.length() - 1).getString("id"))
    }

    @Test fun knownPasswordsFromTheServerAndTypedHere() {
        var known = JSONObject()
        known = WifiKnown.typed(known, "Office", "psk", "typed-pass", false, 1L)
        val list = JSONArray()
            .put(JSONObject().put("ssid", "Office").put("sec", "psk").put("password", "server-pass").put("hidden", false).put("v", 5))
            .put(JSONObject().put("ssid", "Hall").put("sec", "sae").put("password", "hall-pass-1").put("hidden", true).put("v", 6))
            .put(JSONObject().put("ssid", "Guest").put("sec", "open").put("password", JSONObject.NULL).put("v", 7))
        known = WifiKnown.mergeServer(known, list, 2L)
        // typed here: the tablet keeps using that password, so it is the one shown
        assertEquals("typed-pass", known.getJSONObject("Office").getString("password"))
        assertEquals(WifiKnown.TYPED, known.getJSONObject("Office").getString("from"))
        assertEquals("hall-pass-1", known.getJSONObject("Hall").getString("password"))
        assertEquals(WifiKnown.SERVER, known.getJSONObject("Hall").getString("from"))
        assertTrue(known.getJSONObject("Guest").isNull("password"))
        // the same list a minute later: nothing changed, so nothing is written
        val again = WifiKnown.mergeServer(known, list, 99L)
        assertTrue(WifiKnown.sameAll(known, again))
        assertEquals(2L, again.getJSONObject("Hall").getLong("at"))
        // a password that is literally "null" is not the same as no password
        val literal = WifiKnown.mergeServer(known, JSONArray(list.toString()).apply { getJSONObject(2).put("password", "null") }, 5L)
        assertFalse(WifiKnown.sameAll(known, literal))
        assertEquals("null", literal.getJSONObject("Guest").getString("password"))
        // a new password on the server replaces the old one; a network removed on the tablets screen goes
        val next = JSONArray().put(JSONObject().put("ssid", "Hall").put("sec", "sae").put("password", "hall-pass-2").put("v", 9))
        known = WifiKnown.mergeServer(known, next, 3L)
        assertFalse(WifiKnown.sameAll(known, again))
        assertEquals("hall-pass-2", known.getJSONObject("Hall").getString("password"))
        assertFalse(known.has("Guest"))
        assertTrue(known.has("Office"))
        // typed again with a new password: the new one
        known = WifiKnown.typed(known, "Office", "psk", "typed-pass-2", false, 4L)
        assertEquals("typed-pass-2", known.getJSONObject("Office").getString("password"))
    }

    @Test fun knownPasswordsAreCapped() {
        var known = JSONObject()
        for (i in 1..(WifiKnown.MAX + 5)) known = WifiKnown.typed(known, "net-$i", "psk", "password-$i", false, i.toLong())
        assertEquals(WifiKnown.MAX, known.length())
        assertFalse(known.has("net-1"))
        assertTrue(known.has("net-${WifiKnown.MAX + 5}"))
    }
}
