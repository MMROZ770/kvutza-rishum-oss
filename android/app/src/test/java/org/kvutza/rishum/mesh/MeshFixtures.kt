package org.kvutza.rishum.mesh

import org.json.JSONObject
import java.math.BigInteger
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.time.Instant
import java.util.Base64
import java.util.UUID
import kotlin.random.Random

/** A stand-in for the server in the JVM tests: its own P-256 key signs certificates and receipts exactly as the server's texts say. */
class TestServer(val kid: String = "m1-test0000000") {
    val pair: KeyPair = newPair()
    val keys: ServerKeys = ServerKeys(kid, x(pair), y(pair), x(pair), y(pair))

    fun sign(text: String): String = MeshCrypto.b64url(MeshCrypto.derToP1363(derSign(pair, text))!!)

    fun cert(deviceId: String, device: KeyPair, kind: String = "phone", issued: Long, days: Int = 7): Cert {
        val o = JSONObject().put("v", 1).put("kid", kid).put("deviceId", deviceId).put("kind", kind)
            .put("key", JSONObject().put("x", x(device)).put("y", y(device)))
            .put("issuedAt", Instant.ofEpochMilli(issued).toString()).put("expiresAt", Instant.ofEpochMilli(issued + days * 86_400_000L).toString())
        val text = listOf("rishum-mesh-cert", 1, kid, deviceId, kind, x(device), y(device), o.getString("issuedAt"), o.getString("expiresAt")).joinToString("|")
        return Cert.parse(o.put("sig", sign(text)))!!
    }

    fun receipt(item: Item, result: String = "accepted", reason: String? = null, copy: Boolean = false, at: Long = T0): Receipt {
        val h = if (copy) item.hash else null
        val atText = Instant.ofEpochMilli(at).toString()
        val text = listOf("rishum-mesh-receipt", 1, kid, item.id, item.deviceId, result, reason ?: "", h ?: "", atText).joinToString("|")
        val o = JSONObject().put("v", 1).put("kid", kid).put("id", item.id).put("deviceId", item.deviceId).put("result", result)
            .apply { if (reason != null) put("reason", reason); if (h != null) put("h", h) }.put("at", atText).put("sig", sign(text))
        return Receipt.parse(o)!!
    }

    companion object {
        /** 2026-11-24 10:00 UTC */
        const val T0 = 1_795_514_400_000L

        fun newPair(): KeyPair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
        private fun coord(v: BigInteger): String {
            val raw = v.toByteArray()
            val out = ByteArray(32)
            val src = if (raw.size > 32) raw.copyOfRange(raw.size - 32, raw.size) else raw
            System.arraycopy(src, 0, out, 32 - src.size, src.size)
            return MeshCrypto.b64url(out)
        }
        fun x(p: KeyPair) = coord((p.public as ECPublicKey).w.affineX)
        fun y(p: KeyPair) = coord((p.public as ECPublicKey).w.affineY)
        fun derSign(p: KeyPair, text: String): ByteArray =
            Signature.getInstance("SHA256withECDSA").run { initSign(p.private); update(text.toByteArray()); sign() }
        fun derSignB64(p: KeyPair, text: String): String = Base64.getEncoder().encodeToString(derSign(p, text))

        /** an item as the page makes it (the ciphertext here is random bytes: the app never opens one) */
        fun item(deviceId: String, kid: String = "m1-test0000000", ctBytes: Int = 600, id: String = UUID.randomUUID().toString()): Item {
            fun r(n: Int) = MeshCrypto.b64url(Random.nextBytes(n))
            return Item.parse(JSONObject().put("v", 1).put("kid", kid).put("id", id).put("deviceId", deviceId).put("at", "2026-11-24T09:58:01.500Z")
                .put("epk", JSONObject().put("x", r(32)).put("y", r(32))).put("iv", r(12)).put("ct", r(ctBytes)))!!
        }

        fun offer(deviceId: String, items: List<Item>, kid: String = "m1-test0000000"): JSONObject =
            JSONObject().put("v", 1).put("kid", kid).put("deviceId", deviceId).put("items", org.json.JSONArray().apply { items.forEach { put(it.raw) } })
    }
}
