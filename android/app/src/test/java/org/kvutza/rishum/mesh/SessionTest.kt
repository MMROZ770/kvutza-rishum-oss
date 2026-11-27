package org.kvutza.rishum.mesh

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.kvutza.rishum.mesh.TestServer.Companion.T0
import org.kvutza.rishum.mesh.TestServer.Companion.item
import org.kvutza.rishum.mesh.TestServer.Companion.offer
import java.security.KeyPair
import kotlin.random.Random

/**
 * Two devices meet over a link that cuts every message into frames of the smallest MTU (23), as BLE would: the exchange of the
 * plan's 2.6 and 2.7, member with member, member with a phone nobody signed in on, and peers that must be refused.
 */
class SessionTest {
    private val server = TestServer()

    inner class Host(val name: String, val pair: KeyPair = TestServer.newPair(), cert: Cert? = null, val identityOverride: Identity? = null,
                     val keysOverride: ServerKeys? = server.keys) : SessionHost {
        val store = MeshStore()
        /** a hostile member: sends these too, whatever was asked */
        var extra: List<Item> = emptyList()
        val id: Identity = identityOverride ?: Identity(cert, "phone")
        override fun now() = T0 + 3_600_000
        override fun identity() = id
        override fun keys() = keysOverride
        override fun sign(text: String) = TestServer.derSignB64(pair, text)
        override fun nonce(): ByteArray = Random.nextBytes(16)
        override fun inventory() = store.inventory()
        override fun receiptsFor(entries: List<InvEntry>) = store.receiptsFor(entries)
        override fun wants(entries: List<InvEntry>) = store.wants(entries)
        override fun itemsFor(hashes: List<String>) = store.itemsFor(hashes) + extra
        override fun takeItems(items: List<Item>, from: String) = store.accept(items, now())
        override fun takeReceipts(receipts: List<Receipt>) = store.addReceipts(receipts, keys(), now()).verified
    }

    @Test fun aMemberCannotPushWhatNobodyAskedFor() {
        val honest = member("phone-a"); val hostile = member("phone-b")
        val carried = (0 until 5).map { item("tab-1") }
        honest.store.accept(carried, T0)
        val asked = item("tab-2")
        hostile.store.accept(listOf(asked), T0)
        // the hostile member answers the WANT with its one item and 3,000 more nobody asked for (to push the carried ones out)
        hostile.extra = (0 until 3_000).map { item("tab-3", ctBytes = 40) }
        val (sh, _) = meet(honest, hostile, mtu = 517)
        assertEquals(Session.End.DONE, sh.end)
        assertEquals(1, sh.itemsTaken)
        assertEquals((carried.map { it.hash } + asked.hash).toSet(), honest.store.inventory().map { it.h }.toSet())
    }

    private fun member(name: String, kind: String = "phone"): Host {
        val pair = TestServer.newPair()
        return Host(name, pair, server.cert(name, pair, kind, issued = T0))
    }

    /** runs one exchange to its end; returns the two sessions (a started the link) */
    private fun meet(a: Host, b: Host, mtu: Int = 23): Pair<Session, Session> {
        val queue = ArrayDeque<Pair<Boolean, ByteArray>>()     // (to b?, frame)
        val payload = Frames.payloadFor(mtu)
        var idA = 0; var idB = 0
        lateinit var sa: Session; lateinit var sb: Session
        sa = Session(a, { o -> Frames.split(idA++, o.toString().toByteArray(), payload).forEach { queue += true to it } }, { })
        sb = Session(b, { o -> Frames.split(idB++, o.toString().toByteArray(), payload).forEach { queue += false to it } }, { })
        val ra = Frames.Reassembler(); val rb = Frames.Reassembler()
        sa.start(); sb.start()
        var steps = 0
        while (queue.isNotEmpty() && steps++ < 2_000_000) {
            val (toB, frame) = queue.removeFirst()
            if (toB) rb.push(frame)?.let { sb.onMessage(JSONObject(String(it))) } else ra.push(frame)?.let { sa.onMessage(JSONObject(String(it))) }
        }
        return sa to sb
    }

    @Test fun twoMembersSwapItemsAndReceiptsBothWays() {
        val a = member("phone-a"); val b = member("phone-b")
        val own = (0 until 3).map { item("phone-a") }
        a.store.setOffer(offer("phone-a", own))
        val carried = item("tab-1"); val settledElsewhere = item("tab-2")
        b.store.accept(listOf(carried, settledElsewhere), T0)
        a.store.accept(listOf(settledElsewhere), T0)                  // a carried it too, until its receipt came back
        a.store.addReceipts(listOf(server.receipt(settledElsewhere)), server.keys, T0)
        val (sa, sb) = meet(a, b)
        assertEquals(Session.End.DONE, sa.end); assertEquals(Session.End.DONE, sb.end)
        assertEquals("phone-b", sa.peerDeviceId); assertEquals("phone-a", sb.peerDeviceId)
        // b now carries a's three marks; a carries b's one (the settled one went: a gave b its receipt)
        assertEquals(own.map { it.hash }.toSet() + carried.hash, b.store.inventory().map { it.h }.toSet())
        assertEquals(listOf(carried.hash), a.store.inventory().filter { it.deviceId != "phone-a" }.map { it.h })
        assertEquals(3, sb.itemsTaken); assertEquals(1, sa.itemsTaken)
        assertEquals(1, sa.receiptsGiven); assertEquals(1, sb.receiptsTaken)
        assertTrue(sa.moved)
        // meeting again moves nothing new
        val (again, _) = meet(a, b)
        assertEquals(Session.End.DONE, again.end)
        assertEquals(0, again.itemsGiven + again.itemsTaken)
    }

    @Test fun aGuestCarriesForAMemberAndBringsBackReceiptsButGivesNoItems() {
        val m = member("tab-a", kind = "tablet")
        val guest = Host("guest")                      // nobody signed in: no certificate
        val own = (0 until 2).map { item("tab-a") }
        m.store.setOffer(offer("tab-a", own))
        // the guest carries another member's item and has the server's receipt for one of the member's marks
        val other = item("tab-z")
        guest.store.accept(listOf(other, own[0]), T0)                 // it carried own[0] to the server, and its receipt came back
        guest.store.addReceipts(listOf(server.receipt(own[0])), server.keys, T0)
        val (sm, sg) = meet(m, guest)
        assertEquals(Session.End.DONE, sm.end); assertEquals(Session.End.DONE, sg.end)
        assertNull(sm.peerDeviceId)                     // the guest proved nothing (it has nothing to prove)
        assertEquals("tab-a", sg.peerDeviceId)
        // the guest took the member's unsettled mark; the member settled one by the guest's receipt and took nothing from the guest
        assertEquals(setOf(other.hash, own[1].hash), guest.store.inventory().map { it.h }.toSet())
        assertEquals(1, m.store.forPage)
        assertEquals(0, sm.itemsTaken)
        assertEquals(listOf(own[1].hash), m.store.inventory().map { it.h })
    }

    @Test fun twoGuestsHaveNothingToSay() {
        val a = Host("g1"); val b = Host("g2")
        a.store.accept(listOf(item("tab-1")), T0)
        val (sa, sb) = meet(a, b)
        assertEquals(Session.End.NOTHING_TO_DO, sa.end); assertEquals(Session.End.NOTHING_TO_DO, sb.end)
        assertEquals(0, b.store.heldCount)
    }

    @Test fun aForgedCertificateEndsTheLink() {
        val honest = member("phone-a")
        val pair = TestServer.newPair()
        val forger = TestServer(server.kid)                      // the right kid, another key
        val liar = Host("liar", pair, identityOverride = Identity(forger.cert("liar", pair, issued = T0), "phone"))
        liar.store.setOffer(offer("liar", listOf(item("liar"))))
        val (sh, _) = meet(honest, liar)
        assertEquals(Session.End.BAD_PEER, sh.end)
        assertEquals(0, honest.store.heldCount)
    }

    @Test fun aStolenCertificateWithoutItsKeyEndsTheLink() {
        val honest = member("phone-a")
        val victim = TestServer.newPair()
        val cert = server.cert("victim", victim, issued = T0)
        val thief = Host("thief", TestServer.newPair(), identityOverride = Identity(cert, "phone"))   // signs with its own key
        thief.store.setOffer(offer("victim", listOf(item("victim"))))
        val (sh, _) = meet(honest, thief)
        assertEquals(Session.End.BAD_PEER, sh.end)
        assertEquals(0, honest.store.heldCount)
    }

    @Test fun anExpiredOrUnknownCertificateCountsAsAGuest() {
        for (case in listOf("expired", "unknown")) {
            val honest = member("phone-a")
            val pair = TestServer.newPair()
            val cert = if (case == "expired") server.cert("old", pair, issued = T0 - 30L * 86_400_000) else TestServer("m1-zzzz0000000").cert("old", pair, issued = T0)
            val old = Host("old", pair, identityOverride = Identity(cert, "phone"))
            old.store.setOffer(offer("old", listOf(item("old"))))
            honest.store.setOffer(offer("phone-a", listOf(item("phone-a"))))
            val (sh, so) = meet(honest, old)
            assertEquals(case, Session.End.DONE, sh.end)
            assertNull(case, sh.peerDeviceId)
            assertEquals(case, 0, sh.itemsTaken)                 // nothing taken from a device without a valid certificate
            assertEquals(case, 1, so.itemsTaken)                 // but it may carry the member's marks, as a guest does
        }
    }

    @Test fun manyItemsCrossInPartsAndBatches() {
        val a = member("phone-a"); val b = member("phone-b")
        val own = (0 until 450).map { item("phone-a", ctBytes = 300) }
        a.store.setOffer(offer("phone-a", own))
        val (sa, sb) = meet(a, b, mtu = 23)
        assertEquals(Session.End.DONE, sa.end)
        // one session asks for at most MAX_WANT; the next meeting brings the rest
        assertEquals(MeshStore.MAX_WANT, sb.itemsTaken)
        meet(a, b, mtu = 185)
        assertEquals(450, b.store.heldCount)
    }

    @Test fun identityCountsOnlyAValidCertificateForTheAppsOwnKey() {
        val pair = TestServer.newPair()
        val cert = server.cert("phone-a", pair, issued = T0)
        val now = T0 + 3_600_000
        assertTrue(Identity.of(cert, server.keys, TestServer.x(pair), "phone", now).member)
        assertEquals(false, Identity.of(cert, server.keys, TestServer.x(TestServer.newPair()), "phone", now).member)   // another key
        assertEquals(false, Identity.of(cert, server.keys, TestServer.x(pair), "tablet", now).member)                // another kind
        assertEquals(false, Identity.of(cert, server.keys, TestServer.x(pair), "phone", T0 + 9L * 86_400_000).member) // expired
        assertEquals(false, Identity.of(cert, TestServer("m1-other000000").keys, TestServer.x(pair), "phone", now).member)
        assertEquals(false, Identity.of(null, server.keys, TestServer.x(pair), "phone", now).member)
    }

    @Test fun garbageEndsTheSessionWithoutHarm() {
        val a = member("phone-a")
        val sent = ArrayList<JSONObject>()
        var ended: Session? = null
        val s = Session(a, { sent += it }, { ended = it })
        s.start()
        s.onMessage(JSONObject().put("t", "hello").put("v", 1).put("n", "short"))
        assertEquals(Session.End.PROTOCOL, s.end)
        assertTrue(ended === s)
        assertEquals("bye", sent.last().getString("t"))
        val s2 = Session(a, { }, { })
        s2.start()
        s2.onMessage(JSONObject().put("t", "inv").put("last", true))     // an inventory before the hello
        assertEquals(Session.End.PROTOCOL, s2.end)
    }
}
