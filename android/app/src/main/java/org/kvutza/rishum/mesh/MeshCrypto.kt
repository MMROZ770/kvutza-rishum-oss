package org.kvutza.rishum.mesh

import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import java.util.Base64

/**
 * The cryptography the app needs for the Bluetooth mesh (docs/mesh-protocol.md), in plain Java security (the same on Android and in
 * the JVM tests): base64url, the server's P1363 signatures (receipts, certificates) converted to DER, the local keys' DER signatures
 * (the BLE challenge), and the copy hash of an item. The app never opens an item: only the server holds the key that does.
 */
object MeshCrypto {
    private val B64URL = Regex("^[A-Za-z0-9_-]*$")
    private val B64STD = Regex("^[A-Za-z0-9+/]*={0,2}$")

    fun b64url(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

    /** base64url without padding (RFC 4648 §5); null when it is not that */
    fun fromB64url(s: String?): ByteArray? {
        if (s == null || !B64URL.matches(s)) return null
        return try { Base64.getUrlDecoder().decode(s) } catch (_: IllegalArgumentException) { null }
    }

    /** standard base64 (the DER signatures, as Java's reports already send them) */
    fun fromB64(s: String?): ByteArray? {
        if (s == null || !B64STD.matches(s)) return null
        return try { Base64.getDecoder().decode(s) } catch (_: IllegalArgumentException) { null }
    }

    fun sha256(text: String): ByteArray = MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))

    private val p256: ECParameterSpec by lazy {
        AlgorithmParameters.getInstance("EC").apply { init(ECGenParameterSpec("secp256r1")) }.getParameterSpec(ECParameterSpec::class.java)
    }

    /** a P-256 public key from its JWK coordinates (base64url, 32 bytes each); null when they are not that, or not on the curve */
    fun publicKey(x: String?, y: String?): ECPublicKey? {
        val bx = fromB64url(x) ?: return null
        val by = fromB64url(y) ?: return null
        if (bx.size != 32 || by.size != 32) return null
        val px = BigInteger(1, bx)
        val py = BigInteger(1, by)
        if (!onCurve(px, py)) return null
        return try {
            KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(ECPoint(px, py), p256)) as ECPublicKey
        } catch (_: Exception) { null }
    }

    /** y² = x³ + ax + b (mod p): not every provider checks it when it builds a key */
    private fun onCurve(x: BigInteger, y: BigInteger): Boolean {
        val field = p256.curve.field as? java.security.spec.ECFieldFp ?: return false
        val p = field.p
        if (x.signum() < 0 || x >= p || y.signum() < 0 || y >= p) return false
        val left = y.modPow(BigInteger.valueOf(2), p)
        val right = x.modPow(BigInteger.valueOf(3), p).add(p256.curve.a.multiply(x)).add(p256.curve.b).mod(p)
        return left == right
    }

    /** a raw r||s signature (64 bytes, as WebCrypto and the server make it) as an ASN.1 DER SEQUENCE of two INTEGERs */
    fun p1363ToDer(raw: ByteArray): ByteArray? {
        if (raw.size != 64) return null
        fun integer(part: ByteArray): ByteArray {
            var i = 0
            while (i < part.size - 1 && part[i] == 0.toByte()) i++
            val v = part.copyOfRange(i, part.size)
            val body = if (v[0].toInt() and 0x80 != 0) byteArrayOf(0) + v else v
            return byteArrayOf(0x02, body.size.toByte()) + body
        }
        val seq = integer(raw.copyOfRange(0, 32)) + integer(raw.copyOfRange(32, 64))
        return byteArrayOf(0x30, seq.size.toByte()) + seq      // at most 70 bytes: one length byte is enough
    }

    /** the other way (the JVM tests sign with Java and compare with the server's form) */
    fun derToP1363(der: ByteArray): ByteArray? = try {
        require(der[0] == 0x30.toByte())
        var p = 2
        fun next(): ByteArray {
            require(der[p] == 0x02.toByte())
            val len = der[p + 1].toInt()
            val v = der.copyOfRange(p + 2, p + 2 + len)
            p += 2 + len
            val trimmed = v.dropWhile { it == 0.toByte() }.toByteArray()
            require(trimmed.size <= 32)
            return ByteArray(32 - trimmed.size) + trimmed
        }
        next() + next()
    } catch (_: Exception) { null }

    /** SHA256withECDSA, DER, standard base64: a device's local key (reports, relay envelopes, the BLE challenge) */
    fun verifyDer(key: ECPublicKey?, text: String, sigB64: String?): Boolean {
        val sig = fromB64(sigB64) ?: return false
        if (key == null || sig.size < 8 || sig.size > 80) return false
        return try {
            Signature.getInstance("SHA256withECDSA").run { initVerify(key); update(text.toByteArray(Charsets.UTF_8)); verify(sig) }
        } catch (_: Exception) { false }
    }

    /** the server's signature: raw r||s, base64url (receipts, membership certificates) */
    fun verifyP1363(key: ECPublicKey?, text: String, sigB64url: String?): Boolean {
        val der = fromB64url(sigB64url)?.let(::p1363ToDer) ?: return false
        if (key == null) return false
        return try {
            Signature.getInstance("SHA256withECDSA").run { initVerify(key); update(text.toByteArray(Charsets.UTF_8)); verify(der) }
        } catch (_: Exception) { false }
    }
}
