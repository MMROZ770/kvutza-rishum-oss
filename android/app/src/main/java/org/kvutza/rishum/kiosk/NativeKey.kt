package org.kvutza.rishum.kiosk

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec

/**
 * The app's own report key (round 11): an EC P-256 pair in the Android Keystore, the private half never leaves it.
 * The page binds the public half to the registered device once (signed with the device key, POST /api/devices/native-key);
 * from then on the server accepts only reports signed with it (Heartbeat.kt), so nobody else can report for this tablet
 * or read the answer (the hash of the local release code, the registrars' states).
 */
object NativeKey {
    private const val ALIAS = "rishum_native_report"

    private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    @Synchronized private fun ensure(): KeyStore {
        val ks = store()
        if (!ks.containsAlias(ALIAS)) {
            KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").apply {
                initialize(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                    .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_SHA256).build())
            }.generateKeyPair()
        }
        return ks
    }

    /** the public key as a JWK ({ kty, crv, x, y }), or null when the Keystore cannot make one */
    fun jwk(): JSONObject? = try {
        val pub = ensure().getCertificate(ALIAS).publicKey as ECPublicKey
        JSONObject().put("kty", "EC").put("crv", "P-256").put("x", coord(pub.w.affineX)).put("y", coord(pub.w.affineY))
    } catch (_: Exception) { null }

    /** SHA256withECDSA (DER), base64; null when the Keystore fails (the report then goes unsigned, and the server says so) */
    fun sign(text: String): String? = try {
        val key = ensure().getKey(ALIAS, null) as PrivateKey
        val s = Signature.getInstance("SHA256withECDSA").apply { initSign(key); update(text.toByteArray(Charsets.UTF_8)) }
        Base64.encodeToString(s.sign(), Base64.NO_WRAP)
    } catch (_: Exception) { null }

    /** a coordinate as exactly 32 bytes, base64url without padding (the JWK form) */
    private fun coord(v: BigInteger): String {
        val raw = v.toByteArray()
        val out = ByteArray(32)
        val src = if (raw.size > 32) raw.copyOfRange(raw.size - 32, raw.size) else raw
        System.arraycopy(src, 0, out, 32 - src.size, src.size)
        return Base64.encodeToString(out, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }
}
