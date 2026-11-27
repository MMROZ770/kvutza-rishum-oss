package org.kvutza.rishum.mesh

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.kvutza.rishum.mesh.TestServer.Companion.T0
import org.kvutza.rishum.mesh.TestServer.Companion.item
import org.kvutza.rishum.mesh.TestServer.Companion.offer
import kotlin.random.Random

class LinkAndTextTest {
    private val server = TestServer()

    private inner class Host(name: String) : SessionHost {
        val pair = TestServer.newPair()
        val store = MeshStore()
        private val id = Identity(server.cert(name, pair, issued = T0), "phone")
        override fun now() = T0 + 1000
        override fun identity() = id
        override fun keys() = server.keys
        override fun sign(text: String) = TestServer.derSignB64(pair, text)
        override fun nonce(): ByteArray = Random.nextBytes(16)
        override fun inventory() = store.inventory()
        override fun receiptsFor(entries: List<InvEntry>) = store.receiptsFor(entries)
        override fun wants(entries: List<InvEntry>) = store.wants(entries)
        override fun itemsFor(hashes: List<String>) = store.itemsFor(hashes)
        override fun takeItems(items: List<Item>, from: String) = store.accept(items, now())
        override fun takeReceipts(receipts: List<Receipt>) = store.addReceipts(receipts, keys(), now()).verified
    }

    /** a link in memory: frames queue up, the far side reads them in order; closes after the queue empties */
    private class Pipe(override val address: String, override val mtu: Int, val out: ArrayDeque<Pair<Pipe, ByteArray>>) : MeshLink {
        lateinit var far: Pipe
        var closed = false
        var closing = false
        override fun write(frame: ByteArray) { if (!closed) out.addLast(far to frame) }
        override fun closeWhenFlushed() { closing = true }
        override fun close() { closed = true }
    }

    @Test fun anExchangeOverLinksWithTheSmallestMtu() {
        val a = Host("phone-a"); val b = Host("phone-b")
        a.store.setOffer(offer("phone-a", (0 until 25).map { item("phone-a") }))
        val q = ArrayDeque<Pair<Pipe, ByteArray>>()
        val pa = Pipe("b-address", 23, q); val pb = Pipe("a-address", 23, q)
        pa.far = pb; pb.far = pa
        var clock = T0
        val ended = ArrayList<LinkSession>()
        val la = LinkSession(a, pa, { clock }) { ended += it }
        val lb = LinkSession(b, pb, { clock }) { ended += it }
        la.start(); lb.start()
        while (q.isNotEmpty()) { val (to, f) = q.removeFirst(); clock += 5; (if (to === pa) la else lb).onFrame(f) }
        assertEquals(2, ended.size)
        assertEquals(Session.End.DONE, la.session.end)
        assertEquals(25, b.store.heldCount)
        assertTrue(pa.closing && pb.closing)
    }

    @Test fun aSilentPeerTimesOutAndGarbageEndsTheLink() {
        val a = Host("phone-a")
        val p = Pipe("x", 185, ArrayDeque()).also { it.far = it }
        var clock = T0
        val ls = LinkSession(a, p, { clock }) { }
        ls.start()
        clock += LinkSession.IDLE_MS + 1
        ls.checkTime()
        assertEquals(Session.End.TIMEOUT, ls.session.end)
        val ls2 = LinkSession(a, p, { clock }) { }
        ls2.start()
        ls2.onFrame(byteArrayOf(0, 0x80.toByte(), 0) + "not json".toByteArray())
        assertEquals(Session.End.PROTOCOL, ls2.session.end)
        val ls3 = LinkSession(a, p, { clock }) { }
        ls3.linkLost()
        assertEquals(Session.End.LINK_LOST, ls3.session.end)
    }

    @Test fun theRadioGoingOffEndsEveryExchangeAndEmptiesTheTable() {
        val a = Host("phone-a")
        val table = LinkTable()
        val ended = ArrayList<LinkSession>()
        val q = ArrayDeque<Pair<Pipe, ByteArray>>()
        val sessions = (0 until 3).map { k ->
            val p = Pipe("peer-$k", 185, q).also { it.far = it }
            LinkSession(a, p, { T0 }) { ended += it }.also { table.open(p, it); it.start() }
        }
        assertEquals(3, table.size)
        assertTrue(table.has("peer-1"))
        // Bluetooth turned off under the links: the transport never reports them closed; dropAll ends them all, and the table is empty
        assertEquals(3, table.dropAll())
        assertTrue(table.isEmpty)
        assertEquals(3, ended.size)
        assertTrue(sessions.all { it.session.end == Session.End.LINK_LOST })
        // a link reported closed after that: nothing left to end
        assertNull(table.closed(sessions[0].link))
        // and one reported closed while open: its exchange ends, it leaves the table
        val p = Pipe("peer-x", 185, q).also { it.far = it }
        val ls = LinkSession(a, p, { T0 }) { }.also { table.open(p, it); it.start() }
        assertTrue(table.closed(p) === ls)
        assertEquals(Session.End.LINK_LOST, ls.session.end)
        assertTrue(table.isEmpty)
    }

    @Test fun daysByNameNeverAGregorianDate() {
        val today = java.time.LocalDate.of(2026, 11, 24)        // a Tuesday
        assertEquals("היום", MeshText.dayWord(today, today))
        assertEquals("מחר", MeshText.dayWord(today.plusDays(1), today))
        assertEquals("ביום חמישי", MeshText.dayWord(today.plusDays(2), today))
        assertEquals("ביום שישי", MeshText.dayWord(today.plusDays(3), today))
        assertEquals("בשבת", MeshText.dayWord(today.plusDays(4), today))
        assertEquals("ביום ראשון", MeshText.dayWord(today.plusDays(5), today))
        assertEquals("ביום שני", MeshText.dayWord(today.plusDays(6), today))
        val lines = MeshText.panel(MeshState(enabled = true, bluetooth = "on", member = true, nextWindow = T0 + 90 * 60_000L), T0, time) { MeshText.dayWord(today.plusDays(4), today) }
        assertTrue(lines.any { it == "החיפוש הבא: בשבת ב־13:15, 15 דקות לפני הסדר." })
        assertTrue(lines.none { Regex("\\d+\\.\\d+").containsMatchIn(it) })
    }

    private val time = { ms: Long -> if (ms == T0 + 90 * 60_000L) "13:15" else "?" }

    @Test fun theNotificationSaysWhatGoesOn() {
        val base = MeshState(enabled = true, bluetooth = "on", radio = true, service = true, windowEnd = T0 + 90 * 60_000L)
        assertEquals(MeshText.Note("מחפש מכשירים בקרבת מקום", "עד 13:15", "מחפש מכשירים", MeshText.Action.PAUSE), MeshText.note(base, T0, time))
        // on screen outside a window: no stop button (there is no window's service to stop)
        assertEquals("כל עוד האפליקציה פתוחה", MeshText.note(base.copy(windowEnd = null, service = false), T0, time)!!.text)
        assertNull(MeshText.note(base.copy(windowEnd = null, service = false), T0, time)!!.action)
        assertEquals("מחובר למכשיר אחד", MeshText.note(base.copy(connected = 1), T0, time)!!.title)
        assertEquals("מחובר ל־2 מכשירים", MeshText.note(base.copy(connected = 2), T0, time)!!.title)
        val carrying = MeshText.note(base.copy(holding = 12, origins = 3), T0, time)!!
        assertEquals("נושא 12 רישומים מ־3 מכשירים", carrying.title)
        assertEquals("יישלחו כשיהיה חיבור", carrying.text)
        assertEquals("נושא רישום אחד ממכשיר אחד", MeshText.note(base.copy(holding = 1, origins = 1), T0, time)!!.title)
        val sent = MeshText.note(base.copy(lastSentCount = 3, lastSentAt = T0 - 60_000), T0, time)!!
        assertEquals("נשלחו 3 רישומים לשרת", sent.title)
        assertEquals("הקבלות הוחזרו", sent.text)
        // five minutes later the line goes back to what goes on now
        assertEquals("מחפש מכשירים בקרבת מקום", MeshText.note(base.copy(lastSentCount = 3, lastSentAt = T0 - 6 * 60_000), T0, time)!!.title)
        assertEquals(MeshText.Action.BLUETOOTH, MeshText.note(base.copy(bluetooth = "off", radio = false), T0, time)!!.action)
        assertEquals("אין הרשאה למכשירים בקרבת מקום", MeshText.note(base.copy(bluetooth = "no-permission"), T0, time)!!.title)
        // stopped until the next seder, no BLE, the mesh off, nothing going on: no mesh part at all
        assertNull(MeshText.note(base.copy(paused = true), T0, time))
        assertNull(MeshText.note(base.copy(bluetooth = "unsupported"), T0, time))
        assertNull(MeshText.note(base.copy(enabled = false), T0, time))
        assertNull(MeshText.note(base.copy(radio = false), T0, time))
    }

    @Test fun theDetailsWindowExplainsWhatIsMissing() {
        val s = MeshState(enabled = true, bluetooth = "no-permission", alarms = false, nextWindow = T0 + 90 * 60_000L)
        val lines = MeshText.panel(s, T0, time) { "היום" }
        assertTrue(lines.any { it.contains("מכשירים בקרבת מקום") })
        assertTrue(lines.any { it.contains("שעונים מעוררים ותזכורות") })
        val unsupported = MeshText.panel(s.copy(bluetooth = "unsupported"), T0, time) { "היום" }
        assertEquals(1, unsupported.size)
        val guest = MeshText.panel(MeshState(enabled = true, bluetooth = "on", member = false, nextWindow = T0 + 90 * 60_000L), T0, time) { "היום" }
        assertTrue(guest.any { it.startsWith("החיפוש הבא: היום ב־13:15") })
        assertTrue(guest.any { it.contains("אף אחד לא נכנס") })
        val json = MeshState(enabled = true, bluetooth = "on", radio = true, connected = 1, lastSentCount = 2, lastSentAt = T0).toJson()
        assertEquals(1, json.getInt("connected"))
        assertEquals(2, json.getJSONObject("lastSent").getInt("count"))
        assertTrue(json.isNull("until"))
    }
}
