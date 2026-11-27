package org.kvutza.rishum.mesh

import org.json.JSONObject

/**
 * The plan's MeshTransport (2.1, 2.5): the exchange (Session) does not know BLE. A transport finds peers and opens links; a link
 * carries frames in order, one at a time. BLE GATT is the one transport now (BleMesh); an L2CAP channel could replace it later
 * behind the same two interfaces.
 */
interface MeshLink {
    /** a stable name for the cooldown (the peer's address on this link) */
    val address: String
    /** the negotiated MTU (23 until the exchange of MTUs is over) */
    val mtu: Int
    /** queues one frame; the transport sends them in order, the next one after the last was acknowledged */
    fun write(frame: ByteArray)
    /** closes once every queued frame went out (the last message of an exchange must arrive) */
    fun closeWhenFlushed()
    fun close()
}

interface MeshTransport {
    interface Listener {
        /** a peer advertising the mesh's service; advert null when its scan response could not be read */
        fun onPeerSeen(address: String, advert: Advert?)
        /** a link is ready for the exchange (the client subscribed to the server's indications) */
        fun onLinkOpen(link: MeshLink, initiator: Boolean)
        fun onLinkFrame(link: MeshLink, frame: ByteArray)
        fun onLinkClosed(link: MeshLink)
    }

    /** the device has Bluetooth Low Energy at all */
    val supported: Boolean
    /** the radio is on */
    val enabled: Boolean
    /** advertising (the peripheral role) is possible now: not every chip offers it */
    val canAdvertise: Boolean

    fun advertise(advert: Advert)
    fun stopAdvertising()
    fun scan(lowLatency: Boolean)
    fun stopScan()
    val scanning: Boolean
    /** opens a link to a peer seen lately; false when it cannot (unknown, busy) */
    fun connect(address: String): Boolean
    /** everything off: advertising, scanning, the GATT server, every link */
    fun stop()
}

/**
 * The exchanges running now, one per link (the mesh thread's). dropAll: the radio went off (Bluetooth turned off, the window ended):
 * every exchange ends as LINK_LOST and the table is empty, whether the transport reported each link closed or not; a link left here
 * would keep the radio on, and the indicator and the notification on "connected", for ever. Pure (JVM tests).
 */
class LinkTable {
    private val map = LinkedHashMap<MeshLink, LinkSession>()
    val size: Int get() = map.size
    val isEmpty: Boolean get() = map.isEmpty()
    val links: List<MeshLink> get() = map.keys.toList()

    fun open(link: MeshLink, session: LinkSession) { map[link] = session }
    operator fun get(link: MeshLink): LinkSession? = map[link]
    fun has(address: String): Boolean = map.keys.any { it.address == address }
    /** the transport closed the link: its exchange ends (LINK_LOST, unless it ended already) */
    fun closed(link: MeshLink): LinkSession? = map.remove(link)?.also { it.linkLost() }
    fun dropAll(): Int {
        val all = map.values.toList()
        map.clear()
        for (ls in all) ls.linkLost()
        return all.size
    }
    fun checkTime() { for (ls in map.values.toList()) ls.checkTime() }
}

/**
 * One exchange over one link: frames in, messages out, the time limits. The whole exchange may last TOTAL_MS; a link silent for
 * IDLE_MS is given up. One thread at a time (the mesh thread). Pure (JVM tests).
 */
class LinkSession(host: SessionHost, val link: MeshLink, private val now: () -> Long, private val onEnd: (LinkSession) -> Unit) {
    private val reassembler = Frames.Reassembler()
    private var msgId = 0
    private val startedAt = now()
    private var lastHeard = startedAt
    val session = Session(host, ::send) { _ -> link.closeWhenFlushed(); onEnd(this) }
    val address: String get() = link.address

    fun start() = session.start()

    fun onFrame(frame: ByteArray) {
        lastHeard = now()
        val message = try { reassembler.push(frame) } catch (_: Frames.BrokenLink) { session.abort(Session.End.PROTOCOL); return } ?: return
        val o = try { JSONObject(String(message, Charsets.UTF_8)) } catch (_: Exception) { session.abort(Session.End.PROTOCOL); return }
        session.onMessage(o)
    }

    private fun send(o: JSONObject) {
        val bytes = o.toString().toByteArray(Charsets.UTF_8)
        if (bytes.size > Frames.MAX_MESSAGE) { session.abort(Session.End.PROTOCOL); return }
        for (f in Frames.split(msgId++, bytes, Frames.payloadFor(link.mtu))) link.write(f)
    }

    /** called every few seconds: an exchange too long, or a peer silent too long, ends */
    fun checkTime() {
        val t = now()
        if (session.end == null && (t - startedAt > TOTAL_MS || t - lastHeard > IDLE_MS)) session.abort(Session.End.TIMEOUT)
    }

    /** the transport lost the link before the exchange ended */
    fun linkLost() { if (session.end == null) session.abort(Session.End.LINK_LOST) }

    companion object {
        const val TOTAL_MS = 120_000L
        const val IDLE_MS = 20_000L
    }
}
