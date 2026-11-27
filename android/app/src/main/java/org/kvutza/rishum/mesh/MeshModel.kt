package org.kvutza.rishum.mesh

import org.json.JSONArray
import org.json.JSONObject
import java.security.interfaces.ECPublicKey
import java.time.Instant

/**
 * What travels in the mesh (docs/mesh-protocol.md): the server's public keys, a membership certificate, an item (one mark encrypted
 * to the server: the app carries it as an opaque object) and a receipt signed by the server. Pure (JVM tests).
 */

/** a string field, or null when it is missing, JSON null or empty (Android's org.json turns null into "null" in optString) */
internal fun JSONObject.str(key: String): String? =
    if (!has(key) || isNull(key)) null else (opt(key) as? String)?.takeIf { it.isNotEmpty() }

internal fun isoMs(s: String?): Long? = try { if (s == null) null else Instant.parse(s).toEpochMilli() } catch (_: Exception) { null }

private val UUID = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
private val ID = Regex("^[A-Za-z0-9_-]{1,40}$")
private val B64URL = Regex("^[A-Za-z0-9_-]{1,40000}$")

/** GET /api/mesh/keys, or "mesh" in the answer to a signed report: { kid, signKey: { x, y }, encKey: { x, y } } */
class ServerKeys(val kid: String, val signX: String, val signY: String, val encX: String?, val encY: String?) {
    val signKey: ECPublicKey? by lazy { MeshCrypto.publicKey(signX, signY) }

    fun toJson(): JSONObject = JSONObject().put("kid", kid).put("signKey", JSONObject().put("kty", "EC").put("crv", "P-256").put("x", signX).put("y", signY))
        .apply { if (encX != null && encY != null) put("encKey", JSONObject().put("kty", "EC").put("crv", "P-256").put("x", encX).put("y", encY)) }

    companion object {
        fun parse(o: JSONObject?): ServerKeys? {
            if (o == null) return null
            val kid = o.str("kid")?.takeIf { it.length <= 40 } ?: return null
            val sign = o.optJSONObject("signKey") ?: return null
            val enc = o.optJSONObject("encKey")
            val keys = ServerKeys(kid, sign.str("x") ?: return null, sign.str("y") ?: return null, enc?.str("x"), enc?.str("y"))
            return if (keys.signKey != null) keys else null
        }
    }
}

/** a membership certificate (section 3): the device, its local key, its kind, valid until expiresAt; signed by the server (P1363) */
class Cert private constructor(val raw: JSONObject, val kid: String, val deviceId: String, val kind: String, val keyX: String, val keyY: String,
                               private val issuedAtText: String, private val expiresAtText: String, val expiresAt: Long, private val sig: String) {
    enum class Check { OK, UNKNOWN_KID, BAD_SIGNATURE, EXPIRED }

    val key: ECPublicKey? by lazy { MeshCrypto.publicKey(keyX, keyY) }

    fun text() = listOf("rishum-mesh-cert", 1, kid, deviceId, kind, keyX, keyY, issuedAtText, expiresAtText).joinToString("|")

    /**
     * A peer accepts a certificate when it is signed by the server's key of the same kid and has not expired by this device's clock,
     * with slack (a wrong clock must not cut a device off).
     */
    fun check(keys: ServerKeys?, now: Long, slackMs: Long = SLACK_MS): Check = when {
        keys == null || keys.kid != kid -> Check.UNKNOWN_KID
        !MeshCrypto.verifyP1363(keys.signKey, text(), sig) || key == null -> Check.BAD_SIGNATURE
        now > expiresAt + slackMs -> Check.EXPIRED
        else -> Check.OK
    }

    companion object {
        const val SLACK_MS = 24 * 60 * 60_000L

        fun parse(o: JSONObject?): Cert? {
            if (o == null || o.optInt("v") != 1) return null
            val kind = o.str("kind")?.takeIf { it == "phone" || it == "tablet" } ?: return null
            val key = o.optJSONObject("key") ?: return null
            val issued = o.str("issuedAt") ?: return null
            val expires = o.str("expiresAt") ?: return null
            val expiresAt = isoMs(expires) ?: return null
            val deviceId = o.str("deviceId")?.takeIf { ID.matches(it) } ?: return null
            return Cert(o, o.str("kid") ?: return null, deviceId, kind, key.str("x") ?: return null, key.str("y") ?: return null,
                issued, expires, expiresAt, o.str("sig") ?: return null)
        }
    }
}

/** one mark encrypted to the server (section 4). A carrier sees only id, deviceId, at and the size. */
class Item private constructor(val raw: JSONObject, val id: String, val deviceId: String, val kid: String, val at: String) {
    /** the copy hash: names this encrypted copy (a receipt with h applies to it only) */
    val hash: String by lazy {
        val epk = raw.getJSONObject("epk")
        MeshCrypto.b64url(MeshCrypto.sha256(listOf("rishum-mesh-item-copy", 1, kid, id, deviceId, at, epk.getString("x"), epk.getString("y"),
            raw.getString("iv"), raw.getString("ct")).joinToString("|")))
    }
    val size: Int by lazy { raw.toString().length }
    val atMs: Long? get() = isoMs(at)

    companion object {
        /** the outer fields checked as the server does (src/mesh.mjs, cleanItem), and only those kept; null when it cannot be named */
        fun parse(o: JSONObject?): Item? {
            if (o == null) return null
            val id = o.str("id")?.takeIf { UUID.matches(it) } ?: return null
            val deviceId = o.str("deviceId")?.takeIf { ID.matches(it) } ?: return null
            val kid = o.str("kid")?.takeIf { it.length <= 40 } ?: return null
            val at = o.str("at")?.takeIf { it.length <= 40 } ?: return null
            val epk = o.optJSONObject("epk") ?: return null
            val x = epk.str("x")?.takeIf { B64URL.matches(it) } ?: return null
            val y = epk.str("y")?.takeIf { B64URL.matches(it) } ?: return null
            val iv = o.str("iv")?.takeIf { B64URL.matches(it) } ?: return null
            val ct = o.str("ct")?.takeIf { B64URL.matches(it) } ?: return null
            val clean = JSONObject().put("v", 1).put("kid", kid).put("id", id).put("deviceId", deviceId).put("at", at)
                .put("epk", JSONObject().put("x", x).put("y", y)).put("iv", iv).put("ct", ct)
            return Item(clean, id, deviceId, kid, at)
        }
    }
}

/** a receipt signed by the server (section 5). result: accepted, duplicate or rejected (final). */
class Receipt private constructor(val raw: JSONObject, val kid: String, val id: String, val deviceId: String, val result: String,
                                  val reason: String?, val h: String?, val at: String, private val sig: String) {
    fun text() = listOf("rishum-mesh-receipt", 1, kid, id, deviceId, result, reason ?: "", h ?: "", at).joinToString("|")

    fun verify(keys: ServerKeys?): Boolean = keys != null && keys.kid == kid && MeshCrypto.verifyP1363(keys.signKey, text(), sig)

    /** does it settle this copy: the same id and device, and the same copy when it names one */
    fun appliesTo(item: Item): Boolean = id == item.id && deviceId == item.deviceId && (h == null || h == item.hash)
    fun appliesTo(id: String, deviceId: String, hash: String?): Boolean = id == this.id && deviceId == this.deviceId && (h == null || h == hash)

    /** one receipt per id, device and copy (a later one for the same is the same news) */
    val key: String get() = "$id|$deviceId|${h ?: ""}"
    val stored: Boolean get() = result == "accepted" || result == "duplicate"

    companion object {
        private val RESULTS = setOf("accepted", "duplicate", "rejected")

        fun parse(o: JSONObject?): Receipt? {
            if (o == null || o.optInt("v") != 1) return null
            val result = o.str("result")?.takeIf { it in RESULTS } ?: return null
            val id = o.str("id")?.takeIf { it.length <= 40 && !it.contains('|') } ?: return null
            val deviceId = o.str("deviceId")?.takeIf { ID.matches(it) } ?: return null
            val kid = o.str("kid")?.takeIf { it.length <= 40 && !it.contains('|') } ?: return null
            val at = o.str("at")?.takeIf { it.length <= 40 && !it.contains('|') } ?: return null
            val reason = o.str("reason")?.takeIf { it.length <= 80 && !it.contains('|') }
            val h = o.str("h")?.takeIf { it.length <= 64 && !it.contains('|') }
            val clean = JSONObject().put("v", 1).put("kid", kid).put("id", id).put("deviceId", deviceId).put("result", result)
                .apply { if (reason != null) put("reason", reason); if (h != null) put("h", h) }.put("at", at).put("sig", o.str("sig") ?: return null)
            return Receipt(clean, kid, id, deviceId, result, reason, h, at, clean.getString("sig"))
        }

        fun parseAll(a: JSONArray?): List<Receipt> = if (a == null) emptyList() else (0 until a.length()).mapNotNull { parse(a.optJSONObject(it)) }
    }
}
