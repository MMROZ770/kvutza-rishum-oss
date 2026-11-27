package org.kvutza.rishum.mesh

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

/**
 * Against what the server's own code made (android/tools/mesh-vectors.mjs, with src/mesh-crypto.mjs): the app checks the server's
 * P1363 signatures, computes the same copy hash, and verifies a local key's DER signature. test/mesh-vectors.test.mjs keeps the file
 * in step with the server.
 */
class VectorsTest {
    private val v = JSONObject(javaClass.getResource("/mesh-vectors.json")!!.readText())
    private val keys = ServerKeys.parse(v.getJSONObject("keys"))!!
    private val now = Instant.parse("2026-11-25T08:00:00Z").toEpochMilli()

    @Test fun serverKeysParse() {
        assertEquals(v.getJSONObject("keys").getString("kid"), keys.kid)
        assertNotNull(keys.signKey)
        assertNull(ServerKeys.parse(JSONObject().put("kid", "m1-x")))
        assertNull(ServerKeys.parse(JSONObject().put("kid", "m1-x").put("signKey", JSONObject().put("x", "AAAA").put("y", "AAAA"))))
    }

    @Test fun certificateChecksOutWithTheServersKey() {
        val cert = Cert.parse(v.getJSONObject("cert"))!!
        assertEquals("dev-phone-1", cert.deviceId)
        assertEquals("phone", cert.kind)
        assertEquals(Cert.Check.OK, cert.check(keys, now))
        // expired a week ago (beyond the day of slack)
        assertEquals(Cert.Check.EXPIRED, Cert.parse(v.getJSONObject("expired"))!!.check(keys, now))
        // within the slack: one hour after expiry still counts
        assertEquals(Cert.Check.OK, cert.check(keys, cert.expiresAt + 3_600_000))
        assertEquals(Cert.Check.EXPIRED, cert.check(keys, cert.expiresAt + Cert.SLACK_MS + 1))
        // another server key, or a changed field: not the server's
        assertEquals(Cert.Check.UNKNOWN_KID, cert.check(TestServer("m1-other000000").keys, now))
        assertEquals(Cert.Check.UNKNOWN_KID, cert.check(null, now))
        val forged = Cert.parse(JSONObject(v.getJSONObject("cert").toString()).put("deviceId", "dev-other"))!!
        assertEquals(Cert.Check.BAD_SIGNATURE, forged.check(keys, now))
        val otherSigner = ServerKeys(keys.kid, TestServer.x(TestServer.newPair()), TestServer.y(TestServer.newPair()), null, null)
        assertEquals(Cert.Check.BAD_SIGNATURE, cert.check(otherSigner, now))
    }

    @Test fun itemCopyHashIsTheServers() {
        val item = Item.parse(v.getJSONObject("item"))!!
        assertEquals(v.getString("itemHash"), item.hash)
        assertEquals(setOf("v", "kid", "id", "deviceId", "at", "epk", "iv", "ct"), item.raw.keys().asSequence().toSet())
        // a field the server does not know is not carried; one it needs missing: not an item
        assertEquals(item.hash, Item.parse(JSONObject(v.getJSONObject("item").toString()).put("name", "x"))!!.hash)
        assertNull(Item.parse(JSONObject(v.getJSONObject("item").toString()).put("id", "not-a-uuid")))
        assertNull(Item.parse(JSONObject(v.getJSONObject("item").toString()).apply { remove("ct") }))
    }

    @Test fun receiptsCheckOutAndSettleTheRightCopy() {
        val item = Item.parse(v.getJSONObject("item"))!!
        val r = v.getJSONObject("receipts")
        val accepted = Receipt.parse(r.getJSONObject("accepted"))!!
        val copy = Receipt.parse(r.getJSONObject("rejectedCopy"))!!
        val duplicate = Receipt.parse(r.getJSONObject("duplicate"))!!
        for (x in listOf(accepted, copy, duplicate)) assertTrue(x.result, x.verify(keys))
        assertTrue(accepted.appliesTo(item))
        assertTrue(copy.appliesTo(item))
        assertEquals("undecryptable", copy.reason)
        // the rejection names this copy: another copy of the same mark is not settled by it
        val other = TestServer.item(item.deviceId, kid = item.kid, id = item.id)
        assertFalse(copy.appliesTo(other))
        assertTrue(accepted.appliesTo(other))
        // a changed result, or another key: does not check out
        val tampered = Receipt.parse(JSONObject(r.getJSONObject("accepted").toString()).put("result", "duplicate"))!!
        assertFalse(tampered.verify(keys))
        assertFalse(accepted.verify(TestServer(keys.kid).keys))
        assertFalse(accepted.verify(null))
    }

    @Test fun aLocalKeysDerSignature() {
        val h = v.getJSONObject("hello")
        val key = MeshCrypto.publicKey(h.getJSONObject("key").getString("x"), h.getJSONObject("key").getString("y"))
        assertTrue(MeshCrypto.verifyDer(key, h.getString("text"), h.getString("sig")))
        assertFalse(MeshCrypto.verifyDer(key, h.getString("text") + "x", h.getString("sig")))
        assertFalse(MeshCrypto.verifyDer(key, h.getString("text"), "not base64!"))
    }
}
