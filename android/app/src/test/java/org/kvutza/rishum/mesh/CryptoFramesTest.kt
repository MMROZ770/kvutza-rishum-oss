package org.kvutza.rishum.mesh

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import kotlin.random.Random

class CryptoFramesTest {
    @Test fun p1363AndDerBothWays() {
        val pair = TestServer.newPair()
        val key = MeshCrypto.publicKey(TestServer.x(pair), TestServer.y(pair))
        repeat(200) { n ->
            val text = "rishum-test|$n"
            val der = TestServer.derSign(pair, text)
            val raw = MeshCrypto.derToP1363(der)!!
            assertEquals(64, raw.size)
            assertArrayEquals(der, MeshCrypto.p1363ToDer(raw))       // a canonical DER comes back the same (leading zeros, high bits)
            assertTrue(MeshCrypto.verifyP1363(key, text, MeshCrypto.b64url(raw)))
        }
        assertNull(MeshCrypto.p1363ToDer(ByteArray(63)))
        // r or s with leading zero bytes, and with the high bit set
        val edge = ByteArray(64).also { it[2] = 0x7F; it[32] = 0x80.toByte(); it[63] = 1 }
        assertArrayEquals(edge, MeshCrypto.derToP1363(MeshCrypto.p1363ToDer(edge)!!))
    }

    @Test fun base64urlIsStrict() {
        assertNull(MeshCrypto.fromB64url("abc+/"))
        assertNull(MeshCrypto.fromB64url("abc="))
        assertNull(MeshCrypto.fromB64url(null))
        assertArrayEquals(byteArrayOf(-1, -2, -3), MeshCrypto.fromB64url(MeshCrypto.b64url(byteArrayOf(-1, -2, -3))))
        assertNull(MeshCrypto.publicKey("AAAA", "AAAA"))
        assertNull(MeshCrypto.publicKey(MeshCrypto.b64url(ByteArray(32)), MeshCrypto.b64url(ByteArray(32))))   // not on the curve
    }

    @Test fun framesRoundTripAtEveryMtu() {
        for (mtu in listOf(23, 27, 185, 247, 517)) {
            val payload = Frames.payloadFor(mtu)
            assertTrue(payload + Frames.HEADER <= minOf(mtu - 3, 512))
            for (size in listOf(0, 1, payload - 1, payload, payload + 1, 5_000, Frames.MAX_MESSAGE)) {
                val data = Random.nextBytes(size)
                val frames = Frames.split(size % 256, data, payload)
                assertTrue(frames.all { it.size <= payload + Frames.HEADER })
                val r = Frames.Reassembler()
                var out: ByteArray? = null
                frames.forEachIndexed { k, f -> out = r.push(f); if (k < frames.size - 1) assertNull(out) }
                assertArrayEquals("mtu $mtu size $size", data, out)
            }
        }
    }

    @Test fun messagesFollowEachOtherAndBrokenLinksAreSeen() {
        val r = Frames.Reassembler()
        val a = Frames.split(1, "first".toByteArray(), 2)
        val b = Frames.split(2, "second".toByteArray(), 2)
        var got: ByteArray? = null
        for (f in a) got = r.push(f)
        assertEquals("first", String(got!!))
        for (f in b) got = r.push(f)
        assertEquals("second", String(got!!))
        // a missing frame
        val c = Frames.split(3, "third message".toByteArray(), 2)
        val broken = Frames.Reassembler()
        broken.push(c[0])
        try { broken.push(c[2]); fail() } catch (_: Frames.BrokenLink) { }
        // a message larger than allowed
        val small = Frames.Reassembler(maxMessage = 10)
        try { Frames.split(4, ByteArray(50), 8).forEach { small.push(it) }; fail() } catch (_: Frames.BrokenLink) { }
        // a short frame
        try { Frames.Reassembler().push(byteArrayOf(1)); fail() } catch (_: Frames.BrokenLink) { }
        try { Frames.split(0, ByteArray(Frames.MAX_MESSAGE + 1), 100); fail() } catch (_: IllegalArgumentException) { }
    }
}
