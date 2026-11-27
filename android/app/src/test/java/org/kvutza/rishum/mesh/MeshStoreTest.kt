package org.kvutza.rishum.mesh

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.kvutza.rishum.mesh.TestServer.Companion.T0
import org.kvutza.rishum.mesh.TestServer.Companion.item
import org.kvutza.rishum.mesh.TestServer.Companion.offer

class MeshStoreTest {
    private val server = TestServer()
    private val keys = server.keys

    @Test fun thePagesOfferReplacesTheLastOne() {
        val s = MeshStore()
        val a = item("me"); val b = item("me"); val other = item("someone-else")
        assertTrue(s.setOffer(offer("me", listOf(a, b, other))))
        assertEquals(2, s.ownCount)                         // an item of another device in the offer is not this device's
        assertFalse(s.setOffer(offer("me", listOf(a, b))))  // the same set: nothing changed
        s.setOffer(offer("me", listOf(b)))
        assertEquals(listOf(b.hash), s.inventory().map { it.h })
        s.setOffer(offer("me", emptyList()))
        assertEquals(0, s.ownCount)
    }

    @Test fun takesItemsOfOthersOnlyOnceAndNeverItsOwn() {
        val s = MeshStore()
        s.setOffer(offer("me", emptyList()))
        val x = item("tab-1"); val mine = item("me")
        assertEquals(1, s.accept(listOf(x, x, mine), T0))
        assertEquals(1, s.heldCount)
        assertEquals(0, s.accept(listOf(x), T0))
        // wants: not its own, nothing it holds, nothing settled
        val y = item("tab-2")
        assertEquals(listOf(y.hash), s.wants(listOf(InvEntry(x.id, x.deviceId, x.hash), InvEntry(mine.id, "me", mine.hash), InvEntry(y.id, y.deviceId, y.hash))))
        s.accept(listOf(y), T0)
        s.addReceipts(listOf(server.receipt(y)), keys, T0)          // settles the copy it holds: gone, the receipt kept
        assertEquals(1, s.heldCount)
        assertEquals(emptyList<String>(), s.wants(listOf(InvEntry(y.id, y.deviceId, y.hash))))
        assertEquals(0, s.accept(listOf(y), T0))            // an id with a receipt is not taken again
    }

    @Test fun theLimitsLetTheOldestGo() {
        val s = MeshStore()
        for (k in 0 until MeshStore.MAX_HELD + 50) s.accept(listOf(item("tab-${k % 7}", ctBytes = 40)), T0 + k)
        assertEquals(MeshStore.MAX_HELD, s.heldCount)
        val big = MeshStore()
        // about 13.5KB each: 2MB holds some 147
        for (k in 0 until 200) big.accept(listOf(item("tab-1", ctBytes = 10_000)), T0 + k)
        assertTrue(big.heldBytes <= MeshStore.MAX_HELD_BYTES)
        assertTrue(big.heldCount in 140..150)
        // an item too large to carry is not taken
        assertEquals(0, MeshStore().accept(listOf(item("tab-1", ctBytes = 25_000)), T0))
        // no room: wants nothing more
        assertTrue(s.wants((0 until 10).map { item("tab-9").let { i -> InvEntry(i.id, i.deviceId, i.hash) } }).isEmpty())
    }

    @Test fun aReceiptThatChecksOutDeletesWhatItSettles() {
        val s = MeshStore()
        val x = item("tab-1"); val y = item("tab-1")
        s.accept(listOf(x, y), T0)
        val out = s.addReceipts(listOf(server.receipt(x), server.receipt(y, result = "duplicate")), keys, T0)
        assertEquals(2, out.verified)
        assertEquals(2, out.heldDeleted)
        assertEquals(0, s.heldCount)
        assertEquals(2, s.receiptCount)
    }

    @Test fun aReceiptForOneCopyDeletesOnlyThatCopy() {
        val s = MeshStore()
        val bad = item("tab-1"); val good = item("tab-1", id = bad.id)          // two copies of one mark
        s.accept(listOf(bad, good), T0)
        assertEquals(2, s.heldCount)
        s.addReceipts(listOf(server.receipt(bad, result = "rejected", reason = "undecryptable", copy = true)), keys, T0)
        assertEquals(listOf(good.hash), s.inventory().map { it.h })
        // and the genuine copy may still come from another peer: the rejection named the other copy
        val s2 = MeshStore()
        s2.accept(listOf(bad), T0)
        s2.addReceipts(listOf(server.receipt(bad, result = "rejected", reason = "undecryptable", copy = true)), keys, T0)
        assertEquals(0, s2.heldCount)
        assertEquals(1, s2.accept(listOf(good), T0))
        assertEquals(0, s2.accept(listOf(bad), T0))
    }

    @Test fun forgedOrForeignReceiptsCountForNothing() {
        val s = MeshStore()
        val x = item("tab-1")
        s.accept(listOf(x), T0)
        val forged = TestServer(keys.kid).receipt(x)                         // the same kid, another key
        val foreign = TestServer("m1-other000000").receipt(x)
        val out = s.addReceipts(listOf(forged, foreign), keys, T0)
        assertEquals(1, out.invalid)
        assertEquals(1, out.unknownKid)
        assertEquals(1, s.heldCount)
        assertEquals(0, s.addReceipts(listOf(server.receipt(x)), null, T0).verified)   // no server key yet: nothing checks out
        assertEquals(1, s.heldCount)
    }

    @Test fun aReceiptForAnOwnMarkSettlesItAndWaitsForThePage() {
        val s = MeshStore()
        val a = item("me"); val b = item("me")
        s.setOffer(offer("me", listOf(a, b)))
        val out = s.addReceipts(listOf(server.receipt(a)), keys, T0)
        assertEquals(1, out.own)
        assertEquals(1, s.ownOffered)
        assertEquals(listOf(b.hash), s.inventory().map { it.h })              // a settled mark is not offered any more
        assertEquals(listOf(a.id), s.takeForPage().map { it.id })
        // the page has not applied it yet: its next offer still has the mark, and the receipt waits
        s.setOffer(offer("me", listOf(a, b)))
        assertEquals(1, s.forPage)
        assertEquals(listOf(b.hash), s.inventory().map { it.h })
        s.pageApplied(listOf(a.id), emptyList())
        assertEquals(0, s.forPage)
        assertEquals(1, s.ownCount)
        // a receipt for a mark the page settled another way (sent it itself) goes when the offer no longer has it
        s.addReceipts(listOf(server.receipt(b)), keys, T0)
        assertEquals(1, s.forPage)
        s.setOffer(offer("me", emptyList()))
        assertEquals(0, s.forPage)
    }

    @Test fun receiptsForThePageAreHandedAFewTimesOnly() {
        val s = MeshStore()
        val a = item("me")
        s.setOffer(offer("me", listOf(a)))
        s.addReceipts(listOf(server.receipt(a)), keys, T0)
        repeat(MeshStore.MAX_PAGE_TRIES) { assertEquals(1, s.takeForPage().size) }
        assertEquals(0, s.takeForPage().size)
    }

    @Test fun onlyReceiptsAboutWhatItHoldsAreCheckedAtAll() {
        val s = MeshStore()
        val held = item("tab-1")
        s.accept(listOf(held), T0)
        // a stranger's flood: valid receipts about nothing this device holds, and forged ones: none is checked, none kept
        val flood = (0 until 300).map { server.receipt(item("tab-9")) } + (0 until 300).map { TestServer(keys.kid).receipt(item("tab-9")) }
        val out = s.addReceipts(flood, keys, T0)
        assertEquals(600, out.irrelevant)
        assertEquals(0, out.verified)
        assertEquals(0, out.invalid)
        assertEquals(0, s.receiptCount)
        // about an own mark (once the page offered it), or a copy it holds: checked and kept
        val mine = item("me")
        assertEquals(1, s.addReceipts(listOf(server.receipt(mine)), keys, T0).irrelevant)
        s.setOffer(offer("me", listOf(mine)))
        assertEquals(1, s.addReceipts(listOf(server.receipt(mine)), keys, T0).own)
        assertEquals(1, s.addReceipts(listOf(server.receipt(held)), keys, T0).verified)
        assertEquals(2, s.receiptCount)
    }

    @Test fun receiptsGoToPeersThatHoldWhatTheySettle() {
        val s = MeshStore()
        val x = item("tab-1"); val y = item("tab-2")
        s.accept(listOf(x, y), T0)
        s.addReceipts(listOf(server.receipt(x), server.receipt(y, result = "rejected", reason = "bad-signature", copy = true)), keys, T0)
        val asked = s.receiptsFor(listOf(InvEntry(x.id, x.deviceId, x.hash), InvEntry(y.id, y.deviceId, "another-copy")))
        assertEquals(listOf(x.id), asked.map { it.id })                        // the copy rejection is not about that other copy
        assertEquals(2, s.freshReceipts(T0 + 60_000))
        assertEquals(0, s.freshReceipts(T0 + MeshStore.FRESH_RECEIPTS_MS + 1))
    }

    @Test fun forTheServerTheOldestFirstWithinTheLimits() {
        val s = MeshStore()
        val items = (0 until 10).map { item("tab-1", ctBytes = 1000) }
        items.forEachIndexed { k, i -> s.accept(listOf(i), T0 + 10 - k) }       // the last is the oldest
        val batch = s.forServer(3, 1_000_000)
        assertEquals(listOf(items[9].id, items[8].id, items[7].id), batch.map { it.id })
        assertEquals(2, s.forServer(10, items[0].size * 2 + 10).size)
        assertEquals(1, s.drop(listOf(items[0].id to "tab-1", items[1].id to "tab-wrong")))
        assertEquals(9, s.heldCount)
    }

    @Test fun oldReceiptsAndItemsArePruned() {
        val s = MeshStore()
        val x = item("tab-1"); val y = item("tab-1")
        s.accept(listOf(x), T0)
        s.addReceipts(listOf(server.receipt(x)), keys, T0)
        assertEquals(1, s.receiptCount)
        s.accept(listOf(y), T0)
        s.prune(T0 + MeshStore.RECEIPT_MS + 1)
        assertEquals(0, s.receiptCount)
        assertEquals(1, s.heldCount)
        s.prune(T0 + MeshStore.HELD_MS + 1)
        assertEquals(0, s.heldCount)
    }

    @Test fun keptOnDiskAndBack() {
        val s = MeshStore()
        val a = item("me"); val b = item("me"); val x = item("tab-1"); val y = item("tab-2")
        s.setOffer(offer("me", listOf(a, b)))
        s.accept(listOf(x, y), T0)
        s.addReceipts(listOf(server.receipt(a), server.receipt(x)), keys, T0)
        val back = MeshStore.fromJson(org.json.JSONObject(s.toJson().toString()))
        assertEquals("me", back.ownDeviceId)
        assertEquals(s.inventory(), back.inventory())
        assertEquals(1, back.heldCount)
        assertEquals(2, back.receiptCount)
        assertEquals(1, back.forPage)
        assertEquals(0, MeshStore.fromJson(null).heldCount)
        assertEquals(0, MeshStore.fromJson(org.json.JSONObject().put("v", 9)).heldCount)
    }
}
