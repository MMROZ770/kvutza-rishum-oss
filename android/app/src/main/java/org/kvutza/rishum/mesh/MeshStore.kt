package org.kvutza.rishum.mesh

import org.json.JSONArray
import org.json.JSONObject

/** one entry of an inventory: an item a device can give (or holds), named by its id, the device that signed it and its copy hash */
data class InvEntry(val id: String, val deviceId: String, val h: String) {
    fun toJson(): JSONArray = JSONArray().put(id).put(deviceId).put(h)

    companion object {
        fun parse(a: JSONArray?): InvEntry? {
            if (a == null || a.length() != 3) return null
            val id = a.optString(0).takeIf { it.length in 1..40 } ?: return null
            val deviceId = a.optString(1).takeIf { it.length in 1..40 } ?: return null
            val h = a.optString(2).takeIf { it.length in 1..64 } ?: return null
            return InvEntry(id, deviceId, h)
        }
    }
}

/**
 * What a device keeps for the mesh (docs/mesh-protocol.md, sections 4 and 8; the plan, 2.9 and 2.10). Pure, one thread at a time
 * (the mesh thread on the device); persisted as JSON.
 * - own: this device's waiting marks, as the page handed them over (meshOffer, the full set each time). The page keeps the queue; the
 *   app only offers them to peers. An own item whose receipt checked out is "settled": not offered any more, and the receipt waits in
 *   toPage until the page applied it (meshApplied), or until the page's offer no longer has it.
 * - held: items of other devices this device carries, encrypted to the server (opaque). Up to MAX_HELD items and MAX_HELD_BYTES; when
 *   full, the oldest leaves. An item is deleted once a receipt that settles it checked out.
 * - receipts: verified receipts, kept RECEIPT_MS, given to every peer that holds a copy of what they settle. An id that has one is not
 *   taken again.
 */
class MeshStore {
    class Held(val item: Item, val gotAt: Long)
    class Kept(val receipt: Receipt, val gotAt: Long)
    class ToPage(val receipt: Receipt, val gotAt: Long, var tries: Int = 0)
    data class ReceiptsOutcome(val verified: Int, val invalid: Int, val unknownKid: Int, val own: Int, val heldDeleted: Int, val irrelevant: Int = 0)

    var ownDeviceId: String? = null
        private set
    var ownKid: String? = null
        private set
    private val own = LinkedHashMap<String, Item>()           // id → item
    private val settled = HashMap<String, Long>()              // own ids whose receipt checked out → when
    private val toPage = LinkedHashMap<String, ToPage>()       // receipt key → receipt for an own item, until the page applied it
    private val held = LinkedHashMap<String, Held>()           // copy hash → item of another device
    private val receipts = LinkedHashMap<String, Kept>()       // receipt key → verified receipt

    val ownCount: Int get() = own.size
    val heldCount: Int get() = held.size
    val heldBytes: Int get() = held.values.sumOf { it.item.size }
    val receiptCount: Int get() = receipts.size
    /** the devices whose items this one carries */
    val heldOrigins: Int get() = held.values.map { it.item.deviceId }.toSet().size
    /** own items still offered to peers (not settled) */
    val ownOffered: Int get() = own.keys.count { it !in settled }

    // ===== the page's offer =====

    /**
     * The page handed over this device's waiting marks: { v: 1, kid, deviceId, items }. It replaces the previous set. A receipt waiting
     * for the page about a mark that is not in the set any more is dropped (the page settled that mark another way). true: changed.
     */
    fun setOffer(offer: JSONObject?): Boolean {
        if (offer == null) return false
        val deviceId = offer.str("deviceId") ?: return false
        val list = offer.optJSONArray("items") ?: JSONArray()
        val items = (0 until minOf(list.length(), MAX_OWN)).mapNotNull { Item.parse(list.optJSONObject(it)) }.filter { it.deviceId == deviceId }
        val before = own.keys.toSet() to ownDeviceId
        if (ownDeviceId != null && ownDeviceId != deviceId) { settled.clear(); toPage.clear() }
        ownDeviceId = deviceId
        ownKid = offer.str("kid")
        own.clear()
        for (i in items) own[i.id] = i
        settled.keys.retainAll(own.keys)
        toPage.values.removeAll { it.receipt.id !in own.keys }
        return before != (own.keys.toSet() to ownDeviceId)
    }

    /** the page applied receipts (meshApplied): { deleted: [ids], rejected: [ids] } */
    fun pageApplied(deleted: Collection<String>, rejected: Collection<String>) {
        val gone = deleted.toSet() + rejected
        for (id in gone) { own.remove(id); settled.remove(id) }
        toPage.values.removeAll { it.receipt.id in gone }
    }

    /** receipts for own items the page has not applied yet (each try counted; after MAX_PAGE_TRIES it is not handed again) */
    fun takeForPage(): List<Receipt> {
        toPage.values.removeAll { it.tries >= MAX_PAGE_TRIES }
        return toPage.values.map { it.tries++; it.receipt }
    }
    val forPage: Int get() = toPage.size

    // ===== what this device gives and takes =====

    private fun hasReceipt(id: String, deviceId: String, h: String?): Boolean =
        receipts.values.any { it.receipt.appliesTo(id, deviceId, h) } || toPage.values.any { it.receipt.appliesTo(id, deviceId, h) }

    /** what this device can give a peer: its own waiting items (not settled) and what it carries, without what a receipt settled */
    fun inventory(): List<InvEntry> {
        val out = ArrayList<InvEntry>()
        for (i in own.values) if (i.id !in settled && !hasReceipt(i.id, i.deviceId, i.hash)) out += InvEntry(i.id, i.deviceId, i.hash)
        for (hd in held.values) out += InvEntry(hd.item.id, hd.item.deviceId, hd.item.hash)
        return out
    }

    /** the items of the inventory a peer asked for (by copy hash) */
    fun itemsFor(hashes: Collection<String>): List<Item> {
        val want = hashes.toSet()
        val byHash = own.values.filter { it.id !in settled }.associateBy { it.hash } + held.mapValues { it.value.item }
        return want.mapNotNull { byHash[it] }
    }

    /** the receipts this device has for what a peer listed (verified ones only: they are given as they came from the server) */
    fun receiptsFor(entries: Collection<InvEntry>): List<Receipt> {
        if (entries.isEmpty()) return emptyList()
        val all = receipts.values.map { it.receipt } + toPage.values.map { it.receipt }
        val ids = entries.groupBy { it.id }
        return all.filter { r -> ids[r.id]?.any { r.appliesTo(it.id, it.deviceId, it.h) } == true }.distinctBy { it.key }
    }

    /**
     * Of what a peer listed: what this device wants (copy hashes), at most `max`. Not its own marks, nothing it holds already, nothing a
     * receipt settled, and no more than there is room for.
     */
    fun wants(entries: Collection<InvEntry>, max: Int = MAX_WANT): List<String> {
        val out = ArrayList<String>()
        val seen = HashSet<String>()
        val room = (MAX_HELD - held.size).coerceAtLeast(0)
        for (e in entries) {
            if (out.size >= minOf(max, room)) break
            if (e.deviceId == ownDeviceId || e.h in held || !seen.add(e.h)) continue
            if (hasReceipt(e.id, e.deviceId, e.h)) continue
            out += e.h
        }
        return out
    }

    /** items a member gave this device: kept (not its own, not held already, not settled), then the limits. Returns how many were taken. */
    fun accept(items: Collection<Item>, now: Long): Int {
        var n = 0
        for (i in items) {
            if (i.deviceId == ownDeviceId || i.hash in held || hasReceipt(i.id, i.deviceId, i.hash)) continue
            if (i.size > MAX_ITEM_BYTES) continue
            held[i.hash] = Held(i, now)
            n++
        }
        trim()
        return n
    }

    /** the oldest leave first, until the limits hold */
    private fun trim() {
        var bytes = heldBytes
        val it = held.entries.sortedBy { it.value.gotAt }.iterator()
        while ((held.size > MAX_HELD || bytes > MAX_HELD_BYTES) && it.hasNext()) {
            val e = it.next()
            held.remove(e.key)
            bytes -= e.value.item.size
        }
    }

    /** does a receipt settle something this device holds: a copy it carries, or one of its own waiting marks */
    private fun relevant(r: Receipt): Boolean =
        held.values.any { r.appliesTo(it.item) } || (r.deviceId == ownDeviceId && own[r.id]?.let { r.appliesTo(it) } == true)

    /**
     * Receipts from a peer or from the server: each checked with the server's key of its kid; only those that check out count. A
     * verified receipt deletes the held copies it settles, is kept for others, and when it is about an own mark it settles it and waits
     * for the page. Only a receipt about something this device holds is checked at all (a signature check costs: a stranger must not
     * make the phone check thousands of receipts about nothing it has).
     */
    fun addReceipts(list: Collection<Receipt>, keys: ServerKeys?, now: Long): ReceiptsOutcome {
        var verified = 0; var invalid = 0; var unknown = 0; var ownN = 0; var deleted = 0; var irrelevant = 0
        for (r in list.take(MAX_RECEIPTS_IN)) {
            if (keys == null || r.kid != keys.kid) { unknown++; continue }
            if (receipts.containsKey(r.key) || toPage.containsKey(r.key)) continue      // known already (it checked out then)
            if (!relevant(r)) { irrelevant++; continue }
            if (!r.verify(keys)) { invalid++; continue }
            verified++
            val before = held.size
            held.values.removeAll { r.appliesTo(it.item) }
            deleted += before - held.size
            val mine = r.deviceId == ownDeviceId && own[r.id]?.let { r.appliesTo(it) } == true
            if (mine) {
                toPage[r.key] = ToPage(r, now)
                // a receipt about another copy of an own mark (h of a copy this device did not make) settles nothing here
                settled[r.id] = now
                ownN++
            }
            receipts[r.key] = Kept(r, now)
        }
        trimReceipts()
        return ReceiptsOutcome(verified, invalid, unknown, ownN, deleted, irrelevant)
    }

    private fun trimReceipts() {
        if (receipts.size <= MAX_RECEIPTS) return
        val old = receipts.entries.sortedBy { it.value.gotAt }.take(receipts.size - MAX_RECEIPTS).map { it.key }
        for (k in old) receipts.remove(k)
    }

    /** receipts received lately: the advert says "I have receipts for others" */
    fun freshReceipts(now: Long, withinMs: Long = FRESH_RECEIPTS_MS): Int = receipts.values.count { now - it.gotAt in 0..withinMs }

    /** what goes to the server: held items (other devices'), the oldest first, within the limits of one request */
    fun forServer(maxItems: Int, maxBytes: Int): List<Item> {
        val out = ArrayList<Item>()
        var bytes = 0
        for (hd in held.values.sortedBy { it.gotAt }) {
            if (out.size >= maxItems) break
            if (bytes + hd.item.size > maxBytes) continue
            out += hd.item
            bytes += hd.item.size
        }
        return out
    }

    /** E_MESH_ORIGIN: the server refused these (a device that is not a member signed them): they leave, the rest is sent again */
    fun drop(refused: Collection<Pair<String, String>>): Int {
        val set = refused.toSet()
        val before = held.size
        held.values.removeAll { (it.item.id to it.item.deviceId) in set }
        return before - held.size
    }

    /** receipts older than RECEIPT_MS go, and held items older than HELD_MS (their device keeps them until a receipt anyway) */
    fun prune(now: Long) {
        receipts.values.removeAll { now - it.gotAt > RECEIPT_MS || it.gotAt > now + RECEIPT_MS }
        toPage.values.removeAll { now - it.gotAt > RECEIPT_MS }
        held.values.removeAll { now - it.gotAt > HELD_MS }
    }

    /** everything (a revoked device deletes its local data) */
    fun clear() {
        own.clear(); settled.clear(); toPage.clear(); held.clear(); receipts.clear()
        ownDeviceId = null; ownKid = null
    }

    // ===== on disk =====

    fun toJson(): JSONObject = JSONObject().put("v", 1)
        .put("ownDeviceId", ownDeviceId ?: JSONObject.NULL).put("ownKid", ownKid ?: JSONObject.NULL)
        .put("own", JSONArray().apply { own.values.forEach { put(it.raw) } })
        .put("settled", JSONObject().apply { settled.forEach { (k, v) -> put(k, v) } })
        .put("toPage", JSONArray().apply { toPage.values.forEach { put(JSONObject().put("r", it.receipt.raw).put("at", it.gotAt).put("tries", it.tries)) } })
        .put("held", JSONArray().apply { held.values.forEach { put(JSONObject().put("i", it.item.raw).put("at", it.gotAt)) } })
        .put("receipts", JSONArray().apply { receipts.values.forEach { put(JSONObject().put("r", it.receipt.raw).put("at", it.gotAt)) } })

    companion object {
        const val MAX_HELD = 2000
        const val MAX_HELD_BYTES = 2_000_000
        const val MAX_OWN = 2000
        const val MAX_ITEM_BYTES = 30_000           // a mark is about 1.5KB; the server takes no ciphertext over 40,000 characters
        const val MAX_WANT = 400
        const val MAX_RECEIPTS = 6000
        const val MAX_RECEIPTS_IN = 5000
        const val MAX_PAGE_TRIES = 6
        const val RECEIPT_MS = 72 * 60 * 60_000L
        const val HELD_MS = 8 * 24 * 60 * 60_000L
        const val FRESH_RECEIPTS_MS = 30 * 60_000L

        /** a store from its JSON; whatever does not parse is left out (an empty store at worst) */
        fun fromJson(o: JSONObject?): MeshStore {
            val s = MeshStore()
            if (o == null || o.optInt("v") != 1) return s
            s.ownDeviceId = o.str("ownDeviceId")
            s.ownKid = o.str("ownKid")
            o.optJSONArray("own")?.let { a -> for (k in 0 until a.length()) Item.parse(a.optJSONObject(k))?.let { s.own[it.id] = it } }
            o.optJSONObject("settled")?.let { m -> for (k in m.keys()) if (k in s.own) s.settled[k] = m.optLong(k) }
            o.optJSONArray("toPage")?.let { a ->
                for (k in 0 until a.length()) { val e = a.optJSONObject(k) ?: continue; Receipt.parse(e.optJSONObject("r"))?.let { s.toPage[it.key] = ToPage(it, e.optLong("at"), e.optInt("tries")) } }
            }
            o.optJSONArray("held")?.let { a ->
                for (k in 0 until a.length()) { val e = a.optJSONObject(k) ?: continue; Item.parse(e.optJSONObject("i"))?.let { s.held[it.hash] = Held(it, e.optLong("at")) } }
            }
            o.optJSONArray("receipts")?.let { a ->
                for (k in 0 until a.length()) { val e = a.optJSONObject(k) ?: continue; Receipt.parse(e.optJSONObject("r"))?.let { s.receipts[it.key] = Kept(it, e.optLong("at")) } }
            }
            return s
        }
    }
}
