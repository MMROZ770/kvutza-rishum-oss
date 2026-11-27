package org.kvutza.rishum.mesh

import org.json.JSONArray
import org.json.JSONObject

/**
 * Who this device is in the mesh. A member holds a valid certificate for its own local key (a tablet approved for the registrars, or a
 * phone someone signed in on); a guest has none (a phone nobody signed in on, a member whose certificate expired or was not given).
 */
data class Identity(val cert: Cert?, val kind: String) {
    val member: Boolean get() = cert != null
    val deviceId: String? get() = cert?.deviceId

    companion object {
        /**
         * The certificate counts only when it is about this app's own key (the one that signs the challenge), the server's key of its kid
         * signed it, and it has not expired (with the slack a peer allows too).
         */
        fun of(cert: Cert?, keys: ServerKeys?, ownKeyX: String?, kind: String, now: Long): Identity {
            val ok = cert != null && ownKeyX != null && cert.keyX == ownKeyX && cert.kind == kind && cert.check(keys, now) == Cert.Check.OK
            return Identity(if (ok) cert else null, kind)
        }
    }
}

/** what a session needs from the device (the mesh engine on the phone; a fake in the JVM tests) */
interface SessionHost {
    fun now(): Long
    fun identity(): Identity
    fun keys(): ServerKeys?
    /** the local key's DER signature (standard base64), or null when the Keystore fails */
    fun sign(text: String): String?
    fun nonce(): ByteArray
    fun inventory(): List<InvEntry>
    fun receiptsFor(entries: List<InvEntry>): List<Receipt>
    fun wants(entries: List<InvEntry>): List<String>
    fun itemsFor(hashes: List<String>): List<Item>
    /** items a verified member gave; returns how many were kept */
    fun takeItems(items: List<Item>, from: String): Int
    /** receipts from the peer (checked by the host); returns how many checked out */
    fun takeReceipts(receipts: List<Receipt>): Int
}

/**
 * One exchange over one BLE link (the plan, 2.6 and 2.7). Both sides run the same steps:
 * 1. HELLO: version, kind, the certificate (or none: a guest), the kid, 16 random bytes.
 * 2. PROOF (a member only): the local key's DER signature over `rishum-mesh-hello|1|<my random>|<its random>|<my device id>`. A peer
 *    whose certificate checks out with the server's key must prove it holds the key; one that does not, or shows a forged
 *    certificate: BYE and the link closes. A certificate under an unknown kid, or expired: the peer counts as a guest.
 * 3. INV (in parts): what each side holds (its own waiting marks and what it carries).
 * 4. RECEIPTS for what the peer listed, and WANT: what it lacks of the peer's list, only from a verified member.
 * 5. ITEMS for the peer's WANT: only a member gives items (to a member, or to a guest that carries them to the server). A guest gives
 *    receipts only; two guests have nothing to say.
 * 6. DONE when it sent all it will send; once both sent DONE the link closes.
 * Messages are short JSON objects (field "t"); the transport cuts them into frames (Frames). Pure (JVM tests).
 */
class Session(private val host: SessionHost, private val send: (JSONObject) -> Unit, private val onEnd: (Session) -> Unit) {
    enum class End { DONE, NOTHING_TO_DO, BAD_PEER, PROTOCOL, TIMEOUT, LINK_LOST }

    private val me = host.identity()
    private val myNonce = MeshCrypto.b64url(host.nonce())
    private var peerHello: JSONObject? = null
    private var peerNonce: String? = null
    private var peerCert: Cert? = null
    /** null: not decided yet; true: a verified member; false: a guest (no certificate, unknown kid, or expired) */
    var peerMember: Boolean? = null
        private set
    private var sentInv = false
    private val peerInv = ArrayList<InvEntry>()
    private var gotInv = false
    private var sentWant = false
    /** the copy hashes this device asked for (WANT): only these are taken from the peer */
    private val requested = HashSet<String>()
    private var served = false
    private var sentDone = false
    private var gotDone = false
    var end: End? = null
        private set

    var itemsGiven = 0; private set
    var itemsTaken = 0; private set
    var receiptsGiven = 0; private set
    var receiptsTaken = 0; private set
    /** the peer's device id, when it proved its certificate */
    val peerDeviceId: String? get() = if (peerMember == true) peerCert?.deviceId else null
    val peerKind: String? get() = peerHello?.str("kind")
    /** did anything move (the cooldown before meeting the same device again is shorter then) */
    val moved: Boolean get() = itemsGiven + itemsTaken + receiptsGiven + receiptsTaken > 0

    /** the link is ready (the client subscribed to the server's indications): say hello */
    fun start() {
        send(JSONObject().put("t", "hello").put("v", PROTOCOL).put("kind", me.kind).put("cert", me.cert?.raw ?: JSONObject.NULL)
            .put("kid", host.keys()?.kid ?: JSONObject.NULL).put("n", myNonce))
    }

    fun onMessage(o: JSONObject) {
        if (end != null) return
        try {
            when (o.optString("t")) {
                "hello" -> onHello(o)
                "proof" -> onProof(o)
                "inv" -> onInv(o)
                // the host checks a receipt's signature only when it settles something it holds (MeshStore.addReceipts)
                "receipts" -> { val r = Receipt.parseAll(o.optJSONArray("r")); receiptsTaken += host.takeReceipts(r) }
                "want" -> onWant(o)
                "items" -> onItems(o)
                "done" -> { gotDone = true; maybeEnd() }
                "bye" -> finish(if (o.optString("why") == "nothing") End.NOTHING_TO_DO else End.BAD_PEER)
                else -> { }                                   // a later version's message: ignored
            }
        } catch (_: Exception) { bye(End.PROTOCOL, "protocol") }
    }

    /** the transport gave up (a timeout, the link dropped) */
    fun abort(why: End) { if (end == null) finish(why) }

    private fun onHello(o: JSONObject) {
        if (peerHello != null) return bye(End.PROTOCOL, "protocol")
        if (o.optInt("v") < 1) return bye(End.PROTOCOL, "version")
        val nonce = o.str("n")?.takeIf { (MeshCrypto.fromB64url(it)?.size ?: 0) >= 16 } ?: return bye(End.PROTOCOL, "protocol")
        peerHello = o
        peerNonce = nonce
        val cert = if (o.isNull("cert")) null else Cert.parse(o.optJSONObject("cert"))
        if (!o.isNull("cert") && cert == null) return bye(End.BAD_PEER, "cert")
        peerCert = cert
        if (cert == null) peerMember = false
        else when (cert.check(host.keys(), host.now())) {
            Cert.Check.BAD_SIGNATURE -> return bye(End.BAD_PEER, "cert")
            Cert.Check.UNKNOWN_KID, Cert.Check.EXPIRED -> { peerMember = false; peerCert = null }
            Cert.Check.OK -> { }                              // a member once it proves it holds the key (PROOF)
        }
        if (!me.member && peerMember == false) return bye(End.NOTHING_TO_DO, "nothing")    // two guests
        if (me.member) {
            val sig = host.sign(helloText(myNonce, nonce, me.deviceId!!)) ?: return bye(End.PROTOCOL, "key")
            send(JSONObject().put("t", "proof").put("sig", sig))
        }
        if (peerMember == false) afterAuth()
    }

    private fun onProof(o: JSONObject) {
        val cert = peerCert
        val nonce = peerNonce
        // a proof from a guest, or one before the hello: ignored (a guest's proof means nothing)
        if (cert == null || nonce == null || peerMember != null) return
        if (!MeshCrypto.verifyDer(cert.key, helloText(nonce, myNonce, cert.deviceId), o.str("sig"))) return bye(End.BAD_PEER, "proof")
        peerMember = true
        afterAuth()
    }

    private fun afterAuth() {
        if (sentInv) return
        sentInv = true
        val inv = host.inventory()
        val parts = inv.chunked(INV_PART).ifEmpty { listOf(emptyList()) }
        parts.forEachIndexed { k, part ->
            send(JSONObject().put("t", "inv").put("part", k).put("last", k == parts.size - 1).put("e", JSONArray().apply { part.forEach { put(it.toJson()) } }))
        }
    }

    private fun onInv(o: JSONObject) {
        if (gotInv || peerMember == null) return bye(End.PROTOCOL, "protocol")
        val e = o.optJSONArray("e") ?: JSONArray()
        for (k in 0 until e.length()) InvEntry.parse(e.optJSONArray(k))?.let { if (peerInv.size < MAX_INV) peerInv += it }
        if (!o.optBoolean("last", true)) return
        gotInv = true
        // the receipts this device has for what the peer holds (any peer: they are the server's, checked on arrival)
        val receipts = host.receiptsFor(peerInv)
        receipts.chunked(RECEIPTS_PER_MESSAGE).forEach { part ->
            send(JSONObject().put("t", "receipts").put("r", JSONArray().apply { part.forEach { put(it.raw) } }))
        }
        receiptsGiven += receipts.size
        // items only from a member that proved its certificate, and only those asked for here (onItems)
        val want = if (peerMember == true) host.wants(peerInv) else emptyList()
        requested.addAll(want)
        send(JSONObject().put("t", "want").put("e", JSONArray(want)))
        sentWant = true
        maybeDone()
    }

    private fun onWant(o: JSONObject) {
        if (served || peerMember == null) return bye(End.PROTOCOL, "protocol")
        served = true
        // only a member gives items (a guest carries them to the server only), to whoever asked after the hello
        if (me.member) {
            val e = o.optJSONArray("e") ?: JSONArray()
            val hashes = (0 until minOf(e.length(), MAX_INV)).map { e.optString(it) }.filter { it.isNotEmpty() }
            val items = host.itemsFor(hashes)
            var batch = JSONArray(); var bytes = 0
            for (i in items) {
                if (batch.length() > 0 && (batch.length() >= ITEMS_PER_MESSAGE || bytes + i.size > ITEM_BYTES_PER_MESSAGE)) {
                    send(JSONObject().put("t", "items").put("i", batch)); batch = JSONArray(); bytes = 0
                }
                batch.put(i.raw); bytes += i.size
            }
            if (batch.length() > 0) send(JSONObject().put("t", "items").put("i", batch))
            itemsGiven += items.size
        }
        maybeDone()
    }

    /**
     * Items from a member: only copies this device asked for in its WANT, each once. A member that sends what nobody asked for (a
     * hostile one, or a broken one) cannot push the items this device carries out of its store with them.
     */
    private fun onItems(o: JSONObject) {
        val from = peerDeviceId ?: return       // items from a peer that did not prove a certificate: never taken
        val a = o.optJSONArray("i") ?: return
        val items = (0 until a.length()).mapNotNull { Item.parse(a.optJSONObject(it)) }.filter { requested.remove(it.hash) }
        if (items.isNotEmpty()) itemsTaken += host.takeItems(items, from)
    }

    private fun maybeDone() {
        if (sentDone || !sentWant || !served) return
        sentDone = true
        send(JSONObject().put("t", "done"))
        maybeEnd()
    }

    private fun maybeEnd() { if (sentDone && gotDone) finish(End.DONE) }

    private fun bye(why: End, word: String) {
        if (end != null) return
        try { send(JSONObject().put("t", "bye").put("why", word)) } catch (_: Exception) { }
        finish(why)
    }

    private fun finish(why: End) {
        if (end != null) return
        end = why
        onEnd(this)
    }

    companion object {
        const val PROTOCOL = 1
        const val INV_PART = 400                // about 45KB a part
        const val MAX_INV = 4000
        const val RECEIPTS_PER_MESSAGE = 100    // about 35KB
        const val ITEMS_PER_MESSAGE = 20
        const val ITEM_BYTES_PER_MESSAGE = 48_000

        /** the challenge each member signs with its local key; the server never sees it */
        fun helloText(signerNonce: String, otherNonce: String, signerDeviceId: String) = "rishum-mesh-hello|1|$signerNonce|$otherNonce|$signerDeviceId"
    }
}
