package org.kvutza.rishum.mesh

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.kvutza.rishum.LeftNote
import org.kvutza.rishum.PhoneStart
import org.kvutza.rishum.mesh.TestServer.Companion.T0
import java.time.Instant

class MeshRulesTest {
    private val min = 60_000L

    @Test fun windowsInEveryLikelyShape() {
        val iso = { ms: Long -> Instant.ofEpochMilli(ms).toString() }
        val shapes = listOf<Any>(
            JSONArray().put(JSONObject().put("from", iso(T0)).put("to", iso(T0 + 90 * min))),
            JSONArray().put(JSONObject().put("start", T0).put("end", T0 + 90 * min)),
            JSONArray().put(JSONArray().put(T0).put(T0 + 90 * min)),
            JSONObject().put("windows", JSONArray().put(JSONObject().put("from", T0).put("to", T0 + 90 * min))),
            JSONObject().put("tz", "America/New_York").put("list", JSONArray().put(JSONArray().put(iso(T0)).put(iso(T0 + 90 * min)))),
            "[{\"from\":$T0,\"to\":${T0 + 90 * min}}]",
        )
        for (s in shapes) assertEquals(s.toString(), listOf(T0..T0 + 90 * min), SearchWindows.parse(s).list)
        // the server's answer as it is (GET /api/mesh/keys, branch mesh-carry): the keys, windows of ISO times, windowsUntil
        val keysAnswer = JSONObject("""{"kid":"m1-xxxxxxxxxxxx","signKey":{"kty":"EC","crv":"P-256","x":"a","y":"b"},
            "windows":[{"from":"2026-11-24T10:00:00.000Z","to":"2026-11-24T11:30:00.000Z"},{"from":"2026-11-24T12:15:00.000Z","to":"2026-11-24T15:00:00.000Z"}],
            "windowsUntil":"2026-12-01T10:00:00.000Z"}""")
        assertEquals(listOf(T0..T0 + 90 * min, T0 + 135 * min..T0 + 300 * min), SearchWindows.parse(keysAnswer).list)
        assertTrue(SearchWindows.parse(JSONObject().put("windows", JSONObject.NULL)).isEmpty)      // the schedule could not be read
        assertTrue(SearchWindows.parse(null).isEmpty)
        assertTrue(SearchWindows.parse("not json").isEmpty)
        assertTrue(SearchWindows.parse(JSONArray().put(JSONObject().put("from", "x").put("to", 5))).isEmpty)
    }

    @Test fun windowsMergeAndAnswerWhenToSearch() {
        // shacharis 07:15-08:45 and a seder that starts 08:30: one window; afternoon apart; a reversed and a two-day one dropped
        val w = SearchWindows(listOf(T0 + 240 * min..T0 + 330 * min, T0..T0 + 90 * min, T0 + 75 * min..T0 + 150 * min,
            T0 + 500 * min..T0 + 400 * min, T0..T0 + 2 * 24 * 60 * min))
        assertEquals(listOf(T0..T0 + 150 * min, T0 + 240 * min..T0 + 330 * min), w.list)
        assertEquals(T0..T0 + 150 * min, w.at(T0 + 100 * min))
        assertNull(w.at(T0 + 200 * min))
        assertEquals(T0 + 240 * min, w.next(T0 + 200 * min)!!.first)
        assertNull(w.next(T0 + 300 * min))
        assertEquals(T0 + 150 * min, w.lastEndBefore(T0 + 200 * min))
        assertEquals(1, w.after(T0 + 200 * min).list.size)
        assertEquals(w.list, SearchWindows.parse(w.toJson()).list)
    }

    @Test fun theAdvertIsEightBytesAndComesBack() {
        val a = Advert.of(internet = true, items = 300, receipts = false, phone = true, member = true, scanning = true, tag = 0xCAFEBABEL)
        val bytes = a.encode()
        assertEquals(Advert.SIZE, bytes.size)
        val back = Advert.decode(bytes)!!
        assertEquals(a, back)
        assertTrue(back.internet && back.hasItems && back.phone && back.member && back.scanning && !back.hasReceipts)
        assertEquals(0xFFFF, Advert.decode(Advert.of(false, 100_000, false, false, false, false, 1).encode())!!.items)
        assertNull(Advert.decode(byteArrayOf(9, 0, 0, 0, 0, 0, 0, 0)))
        assertNull(Advert.decode(ByteArray(3)))
        assertNull(Advert.decode(null))
    }

    private fun ad(internet: Boolean = false, items: Int = 0, receipts: Boolean = false, member: Boolean = true, scanning: Boolean = true, tag: Long = 5) =
        Advert.of(internet, items, receipts, phone = true, member = member, scanning = scanning, tag = tag)

    @Test fun whoConnectsToWhom() {
        // nothing to move: nobody connects
        assertFalse(ConnectPolicy.shouldConnect(ad(), ad(tag = 9), T0))
        // a member with items connects to one with internet, or to a member
        assertTrue(ConnectPolicy.shouldConnect(ad(items = 3), ad(internet = true, member = false, tag = 9), T0))
        assertTrue(ConnectPolicy.shouldConnect(ad(items = 3), ad(tag = 9), T0))
        // a guest's items go to the server only: it does not connect to give them
        assertFalse(ConnectPolicy.shouldConnect(ad(items = 3, member = false), ad(tag = 9), T0))
        // internet fetches from a member that holds items, not from a guest
        assertTrue(ConnectPolicy.shouldConnect(ad(internet = true, member = false), ad(items = 2, tag = 9), T0))
        assertFalse(ConnectPolicy.shouldConnect(ad(internet = true), ad(items = 2, member = false, tag = 9), T0))
        // fresh receipts go to whoever holds items, or to a member
        assertTrue(ConnectPolicy.shouldConnect(ad(receipts = true, member = false), ad(items = 1, member = false, tag = 9), T0))
        // both want: the smaller tag connects; unless the other does not scan (Android 10-11 in the background), then this one does
        assertTrue(ConnectPolicy.shouldConnect(ad(items = 1, tag = 3), ad(items = 1, tag = 9), T0))
        assertFalse(ConnectPolicy.shouldConnect(ad(items = 1, tag = 9), ad(items = 1, tag = 3), T0))
        assertTrue(ConnectPolicy.shouldConnect(ad(items = 1, tag = 9), ad(items = 1, tag = 3, scanning = false), T0))
        // an advert that could not be read: connect when there is something to give or internet
        assertTrue(ConnectPolicy.shouldConnect(ad(items = 1), null, T0))
        assertFalse(ConnectPolicy.shouldConnect(ad(), null, T0))
    }

    @Test fun theSameDeviceIsLeftAloneForAWhile() {
        val me = ad(items = 1, tag = 3); val peer = ad(items = 1, tag = 9)
        val moved = ConnectPolicy.Last(T0, peer.flags, moved = true)
        assertFalse(ConnectPolicy.shouldConnect(me, peer, T0 + 30_000, moved))
        assertTrue(ConnectPolicy.shouldConnect(me, peer, T0 + ConnectPolicy.COOLDOWN_MS, moved))
        val idle = ConnectPolicy.Last(T0, peer.flags, moved = false)
        assertFalse(ConnectPolicy.shouldConnect(me, peer, T0 + 5 * min, idle))
        assertTrue(ConnectPolicy.shouldConnect(me, peer, T0 + ConnectPolicy.IDLE_COOLDOWN_MS, idle))
        // its flags changed (it got internet): at once
        assertTrue(ConnectPolicy.shouldConnect(me, ad(items = 1, internet = true, tag = 9), T0 + 1_000, moved))
    }

    @Test fun whenTheServiceRunsAndTheRadioIsOn() {
        fun m(enabled: Boolean = true, ready: Boolean = true, bt: Boolean = true, window: Boolean = false, visible: Boolean = false,
              own: Int = 0, held: Int = 0, since: Long? = null) = MeshMode.of(enabled, ready, bt, window, visible, own, held, since)
        // the tablet (no mesh): as before, only marks waiting decide here
        assertEquals(MeshMode.Mode(service = true, radio = false, connectedDevice = false), m(enabled = false, own = 2, window = true))
        // a window: the service (connectedDevice) and the radio
        assertEquals(MeshMode.Mode(service = true, radio = true, connectedDevice = true), m(window = true))
        // Bluetooth off in a window: the service still runs (its notification says so), no radio
        assertEquals(MeshMode.Mode(service = true, radio = false, connectedDevice = true), m(window = true, bt = false))
        // no permission: no mesh service; own marks still get theirs (dataSync)
        assertEquals(MeshMode.Mode(service = false, radio = false, connectedDevice = false), m(ready = false, window = true))
        assertEquals(MeshMode.Mode(service = true, radio = false, connectedDevice = false), m(ready = false, own = 1))
        // the app open outside a window: it searches, without a service
        assertEquals(MeshMode.Mode(service = false, radio = true, connectedDevice = false), m(visible = true))
        // after the window: items of others keep the service for two hours, waiting for a network
        assertTrue(m(held = 3, since = 30 * min).service)
        assertFalse(m(held = 3, since = MeshMode.CARRY_AFTER_MS + 1).service)
        assertFalse(m(held = 3, since = 30 * min).radio)
        // own marks only, outside a window, the radio off: dataSync (Play: the type says what the service does); in a window: connectedDevice
        assertEquals(MeshMode.Mode(service = true, radio = false, connectedDevice = false), m(own = 2))
        assertEquals(MeshMode.Mode(service = true, radio = true, connectedDevice = true), m(own = 2, window = true))
        // carrying others' marks after a window: connectedDevice only with the app on screen (the radio works there); else dataSync
        assertFalse(m(held = 3, since = 30 * min).connectedDevice)
        assertTrue(m(held = 3, since = 30 * min, visible = true).connectedDevice)
        // nothing at all: nothing
        assertEquals(MeshMode.Mode(service = false, radio = false, connectedDevice = false), m())
        // "stop until the next seder": no search and no mesh service, even on screen; own marks still keep a service
        assertEquals(MeshMode.Mode(service = false, radio = false, connectedDevice = false), MeshMode.of(true, true, true, true, true, 0, 5, null, paused = true))
        assertEquals(MeshMode.Mode(service = true, radio = false, connectedDevice = false), MeshMode.of(true, true, true, true, false, 2, 0, null, paused = true))
    }

    @Test fun carryingAfterAWindowIsDataSyncOutOfTheScreen() {
        fun m(visible: Boolean = false, own: Int = 0, held: Int = 3, since: Long? = 30 * min) =
            MeshMode.of(true, true, true, false, visible, own, held, since)
        // the app in the background: the radio is off, the service only delivers what it carries: dataSync
        assertEquals(MeshMode.Mode(service = true, radio = false, connectedDevice = false), m())
        // the app opens meanwhile: connectedDevice and the radio, as in a window
        assertEquals(MeshMode.Mode(service = true, radio = true, connectedDevice = true), m(visible = true))
        // nothing left to deliver (all handed to the server), or the two hours are over: no service, unless own marks wait
        assertEquals(MeshMode.Mode(service = false, radio = false, connectedDevice = false), m(held = 0))
        assertEquals(MeshMode.Mode(service = false, radio = false, connectedDevice = false), m(since = MeshMode.CARRY_AFTER_MS + 1))
        assertEquals(MeshMode.Mode(service = true, radio = false, connectedDevice = false), m(own = 2, since = MeshMode.CARRY_AFTER_MS + 1))
        // no Bluetooth permission: no mesh service at all (own marks still get theirs)
        assertFalse(MeshMode.of(true, false, true, false, false, 0, 3, 30 * min).service)

        val cd = "connectedDevice"; val ds = "dataSync"
        // the window ends with the app in the background: the exact alarm moves connectedDevice to dataSync (it keeps delivering)
        assertEquals(ds, ServiceTypeRule.pick(cd, ds, ServiceTypeRule.mayChange(34, visible = false, exempt = true, unrestricted = false)))
        // the app leaves the screen while carrying: onStop asks inside Android's grace (exempt); refused or with no exemption, the same
        // rule as elsewhere: others' items alone stop it (HeartbeatJob delivers them), own marks keep the notification
        assertEquals(ServiceTypeRule.Refused.STOP, ServiceTypeRule.afterRefusal(cd, ds, cd, waiting = 0))
        assertEquals(ServiceTypeRule.Refused.STOP_KEEP_NOTE, ServiceTypeRule.afterRefusal(cd, ds, cd, waiting = 1))
        // opening the app while carrying, as dataSync: on screen the type may change, to connectedDevice
        assertEquals(cd, ServiceTypeRule.pick(ds, cd, ServiceTypeRule.mayChange(34, visible = true, exempt = false, unrestricted = false)))
    }

    /**
     * The bug of 25.11 (S24, 1.7.0/36, test 2b): the exact alarm at 01:30:00 came, but no service and no notification. The process was
     * alive since 00:32 (the report job every 15 minutes holds it), so the mesh had last looked before the window: mode.service false.
     */
    @Test fun theAlarmAtAWindowsStartStartsTheServiceWithTheProcessAlive() {
        val cd = "connectedDevice"; val ds = "dataSync"
        // the mesh's last look, a few minutes before the window: nothing to do (no marks, nothing carried)
        val lastLook = MeshMode.of(true, bleReady = true, btOn = true, inWindow = false, visible = false, ownWaiting = 0, held = 0, sinceWindowEnd = null)
        assertFalse(lastLook.service)
        // 01:30:00, the exact alarm: a window by the clock (Mesh.windowNow), before the mesh looks again
        val meshWants = ServiceWant.service(lastLook, windowByClock = true)
        assertTrue(meshWants)
        // the receiver, inside the alarm's exemption, out of the screen: the service starts
        assertEquals(PhoneStart.Do.START, PhoneStart.of(waiting = 0, meshWants = meshWants, nowOrExempt = true, visible = false, offline = false))
        // its first startForeground: connectedDevice (a first start takes the wanted type)
        val wanted = if (ServiceWant.connectedDevice(lastLook, bleReady = true, windowByClock = true, visible = false)) cd else ds
        assertEquals(cd, ServiceTypeRule.pick(null, wanted, mayChange = false))
        // the service's own checks before the mesh looks again (a status change, its tick): it keeps running, it does not stop itself
        assertTrue(PhoneStart.shouldRun(0, ServiceWant.service(lastLook, windowByClock = true)))
        // why the receiver must decide: the start the mesh asks for once it looked has no exemption, and out of the screen it starts
        // nothing (Mesh.evaluate → startIfNeeded without exempt); before the fix that was the only start, so the window had no service
        val looked = MeshMode.of(true, true, true, true, false, 0, 0, null)
        assertTrue(looked.service)
        assertEquals(PhoneStart.Do.NOTHING, PhoneStart.of(0, ServiceWant.service(looked, true), nowOrExempt = false, visible = false, offline = false))
        // an alarm with no exemption (inexact, the battery restricted) starts nothing either: only the exemption does
        assertEquals(PhoneStart.Do.NOTHING, PhoneStart.of(0, meshWants, nowOrExempt = false, visible = false, offline = false))
        // own marks waiting, a dataSync service already running: the receiver changes its type inside the exemption
        assertEquals(cd, ServiceTypeRule.pick(ds, wanted, ServiceTypeRule.mayChange(34, visible = false, exempt = true, unrestricted = false)))
    }

    @Test fun aWindowByTheClockAddsNothingTheMeshWouldNotWant() {
        // whenever the mesh looked in the same window state, the clock gives the same answer as the mesh (it only says it sooner)
        for (ble in listOf(true, false)) for (bt in listOf(true, false)) for (win in listOf(true, false)) for (vis in listOf(true, false))
            for (own in listOf(0, 2)) for (held in listOf(0, 3)) for (since in listOf(null, 30 * min)) for (paused in listOf(true, false)) {
                val m = MeshMode.of(true, ble, bt, win, vis, own, held, since, paused = paused)
                val byClock = win && ble && !paused        // Mesh.windowNow: a window, not paused, BLE ready
                val case = "ble=$ble bt=$bt win=$win vis=$vis own=$own held=$held since=$since paused=$paused"
                assertEquals(case, m.service, ServiceWant.service(m, byClock))
                assertEquals(case, m.connectedDevice, ServiceWant.connectedDevice(m, ble, byClock, vis))
            }
        val before = MeshMode.Mode(service = false, radio = false, connectedDevice = false)
        // paused by the user, or no Bluetooth permission: no window by the clock, and nothing from it
        assertFalse(ServiceWant.service(before, windowByClock = false))
        assertEquals(PhoneStart.Do.NOTHING, PhoneStart.of(0, false, nowOrExempt = true, visible = false, offline = false))
        // the window ended by the clock, the mesh not yet looked again: what it decided stays until it looks (the end alarm looks first)
        assertTrue(ServiceWant.service(MeshMode.Mode(service = true, radio = true, connectedDevice = true), windowByClock = false))
        // leaving the screen right as a window starts, before the mesh looked (onPause, now): the service starts
        assertEquals(PhoneStart.Do.START, PhoneStart.of(0, ServiceWant.service(before, true), nowOrExempt = true, visible = false, offline = false))
        // on screen and online with only own marks: a short wait first (no notification flashing for every mark); offline at once
        assertEquals(PhoneStart.Do.LATER, PhoneStart.of(1, false, nowOrExempt = false, visible = true, offline = false))
        assertEquals(PhoneStart.Do.START, PhoneStart.of(1, false, nowOrExempt = false, visible = true, offline = true))
        // on screen in a window: at once
        assertEquals(PhoneStart.Do.START, PhoneStart.of(0, ServiceWant.service(before, true), nowOrExempt = false, visible = true, offline = false))
    }

    @Test fun whereAndroidAllowsAScan() {
        assertTrue(MeshMode.canScan(35, visible = false, scanPermission = true, fineLocation = false, locationOn = false))
        assertFalse(MeshMode.canScan(31, visible = true, scanPermission = false, fineLocation = true, locationOn = true))
        // Android 10 and 11: only on screen, with the location permission and switch
        assertTrue(MeshMode.canScan(30, visible = true, scanPermission = false, fineLocation = true, locationOn = true))
        assertFalse(MeshMode.canScan(30, visible = false, scanPermission = false, fineLocation = true, locationOn = true))
        assertFalse(MeshMode.canScan(29, visible = true, scanPermission = false, fineLocation = true, locationOn = false))
        // Android 8 and 9: the location permission
        assertTrue(MeshMode.canScan(27, visible = false, scanPermission = false, fineLocation = true, locationOn = false))
        assertFalse(MeshMode.canScan(26, visible = true, scanPermission = false, fineLocation = false, locationOn = true))
    }

    @Test fun whatTheServersAnswersMean() {
        val server = TestServer()
        val item = TestServer.item("tab-1")
        val ok = JSONObject().put("kid", server.kid).put("receipts", JSONArray().put(server.receipt(item).raw)).put("counts", JSONObject())
        val r = RelayOutcome.of(200, ok.toString()) as RelayOutcome.Receipts
        assertEquals(1, r.receipts.size)
        assertEquals(server.kid, r.kid)
        val origin = JSONObject().put("error", "x").put("code", "E_MESH_ORIGIN").put("refused", JSONArray().put(JSONObject().put("id", item.id).put("deviceId", "tab-1").put("reason", "device-revoked")))
        assertEquals(RelayOutcome.Origin(listOf(item.id to "tab-1")), RelayOutcome.of(403, origin.toString()))
        assertEquals(RelayOutcome.Signature, RelayOutcome.of(403, "{\"error\":\"x\",\"code\":\"E_MESH_SIGNATURE\"}"))
        assertEquals(RelayOutcome.NotMember, RelayOutcome.of(403, "{\"error\":\"x\",\"code\":\"E_MESH_RELAY\"}"))
        assertEquals(RelayOutcome.Rate(120_000), RelayOutcome.of(429, "{\"code\":\"E_MESH_RATE\",\"retryAfter\":120}"))
        assertEquals(RelayOutcome.Rate(60_000), RelayOutcome.of(429, null))
        assertEquals(RelayOutcome.Bad, RelayOutcome.of(400, "{\"code\":\"E_MESH_BAD\"}"))
        assertEquals(RelayOutcome.Bad, RelayOutcome.of(404, "not json"))
        assertEquals(RelayOutcome.Failed, RelayOutcome.of(503, null))
        assertEquals(RelayOutcome.Failed, RelayOutcome.of(200, "not json"))
        assertEquals(RelayOutcome.Failed, RelayOutcome.of(-1, null))
    }

    @Test fun theAlarmsStartTheWindowAndStopTheRadioAfterIt() {
        val w = SearchWindows(listOf(T0..T0 + 90 * min, T0 + 300 * min..T0 + 400 * min))
        // before the first window: start at its start; wake at its end (set again when the start fires)
        assertEquals(AlarmPlan.Plan(T0, T0 + 90 * min + 1_000), AlarmPlan.of(w, T0 - 10 * min))
        // in a window: the next start, and a wake at this window's end (the radio stops then, CPU asleep or not)
        assertEquals(AlarmPlan.Plan(T0 + 300 * min, T0 + 90 * min + 1_000), AlarmPlan.of(w, T0 + 30 * min))
        // after it, while others' marks may still be carried: a wake when that time ends
        assertEquals(AlarmPlan.Plan(T0 + 300 * min, T0 + 90 * min + MeshMode.CARRY_AFTER_MS + 1_000), AlarmPlan.of(w, T0 + 100 * min))
        // after the last window and its carrying time: nothing
        assertEquals(AlarmPlan.Plan(null, null), AlarmPlan.of(w, T0 + 400 * min + MeshMode.CARRY_AFTER_MS + 1))
        assertEquals(AlarmPlan.Plan(null, null), AlarmPlan.of(SearchWindows.NONE, T0))
    }

    @Test fun theKeysAreAskedRarely() {
        val hour = 60 * min
        // no keys yet: at once (but not twice within a minute, and never before a 429's retryAfter)
        assertTrue(KeysRule.due(T0, hasKeys = false, keysAt = 0, triedAt = 0, retryAt = 0, windowsUntil = 0))
        assertFalse(KeysRule.due(T0, hasKeys = false, keysAt = 0, triedAt = T0 - 30_000, retryAt = 0, windowsUntil = 0))
        assertFalse(KeysRule.due(T0, hasKeys = false, keysAt = 0, triedAt = 0, retryAt = T0 + 1, windowsUntil = 0))
        val until = T0 + 7 * 24 * hour
        // fresh keys and a week of windows: not again for an hour, whatever goes on around
        assertFalse(KeysRule.due(T0 + 50 * min, hasKeys = true, keysAt = T0, triedAt = T0, retryAt = 0, windowsUntil = until))
        assertTrue(KeysRule.due(T0 + hour + 1, hasKeys = true, keysAt = T0, triedAt = T0, retryAt = 0, windowsUntil = until))
        // the app opens: again after 5 minutes, not sooner
        assertFalse(KeysRule.due(T0 + 4 * min, hasKeys = true, keysAt = T0, triedAt = T0, retryAt = 0, windowsUntil = until, opening = true))
        assertTrue(KeysRule.due(T0 + 6 * min, hasKeys = true, keysAt = T0, triedAt = T0, retryAt = 0, windowsUntil = until, opening = true))
        // the windows held run out within 12 hours: again
        assertTrue(KeysRule.due(T0 + 20 * min, hasKeys = true, keysAt = T0, triedAt = T0, retryAt = 0, windowsUntil = T0 + 10 * hour))
    }

    @Test fun theServiceChangesItsTypeOnlyWhereAndroidAllowsIt() {
        val cd = "connectedDevice"; val ds = "dataSync"
        // the first start: the wanted type, wherever it starts from
        assertEquals(cd, ServiceTypeRule.pick(null, cd, mayChange = false))
        // running as dataSync (own marks), a window begins: inside the exact alarm (or on screen) it moves; from a tick it stays
        assertEquals(cd, ServiceTypeRule.pick(ds, cd, mayChange = true))
        assertEquals(ds, ServiceTypeRule.pick(ds, cd, mayChange = false))
        // running as connectedDevice, the window ended: from the tick (or an inexact alarm) it keeps its type, with the radio off;
        // inside the exact alarm at the window's end it moves
        assertEquals(cd, ServiceTypeRule.pick(cd, ds, mayChange = false))
        assertEquals(ds, ServiceTypeRule.pick(cd, ds, mayChange = true))
        // nothing to change
        assertEquals(cd, ServiceTypeRule.pick(cd, cd, mayChange = false))
    }

    @Test fun whereTheTypeMayChange() {
        // Android 12+: only on screen, inside an exemption (an exact alarm, a tap on the notification's button), or "unrestricted" battery
        assertFalse(ServiceTypeRule.mayChange(31, visible = false, exempt = false, unrestricted = false))
        assertFalse(ServiceTypeRule.mayChange(35, visible = false, exempt = false, unrestricted = false))
        assertTrue(ServiceTypeRule.mayChange(35, visible = true, exempt = false, unrestricted = false))
        assertTrue(ServiceTypeRule.mayChange(35, visible = false, exempt = true, unrestricted = false))
        assertTrue(ServiceTypeRule.mayChange(35, visible = false, exempt = false, unrestricted = true))
        // before Android 12 nothing limits a start from the background: always
        assertTrue(ServiceTypeRule.mayChange(30, visible = false, exempt = false, unrestricted = false))
        assertTrue(ServiceTypeRule.mayChange(26, visible = false, exempt = false, unrestricted = false))
        // the end of a window on Android 14: the exact alarm moves connectedDevice to dataSync; the minute's tick may not
        val cd = "connectedDevice"; val ds = "dataSync"
        assertEquals(ds, ServiceTypeRule.pick(cd, ds, ServiceTypeRule.mayChange(34, visible = false, exempt = true, unrestricted = false)))
        assertEquals(cd, ServiceTypeRule.pick(cd, ds, ServiceTypeRule.mayChange(34, visible = false, exempt = false, unrestricted = false)))
    }

    @Test fun aRefusedStartForeground() {
        val cd = "connectedDevice"; val ds = "dataSync"; val special = "specialUse"
        // running already (dataSync that may not become connectedDevice, or the notification again): it goes on as it was
        assertEquals(ServiceTypeRule.Refused.KEEP, ServiceTypeRule.afterRefusal(ds, cd, cd, waiting = 3))
        assertEquals(ServiceTypeRule.Refused.KEEP, ServiceTypeRule.afterRefusal(ds, ds, cd, waiting = 3))
        assertEquals(ServiceTypeRule.Refused.KEEP, ServiceTypeRule.afterRefusal(cd, cd, cd, waiting = 0))
        assertEquals(ServiceTypeRule.Refused.KEEP, ServiceTypeRule.afterRefusal(special, special, cd, waiting = 0))     // the tablet
        // the first start as connectedDevice refused (a Bluetooth permission taken away): dataSync while own marks wait, else stop
        assertEquals(ServiceTypeRule.Refused.DATA_SYNC, ServiceTypeRule.afterRefusal(null, cd, cd, waiting = 2))
        assertEquals(ServiceTypeRule.Refused.STOP, ServiceTypeRule.afterRefusal(null, cd, cd, waiting = 0))
        // the first start as dataSync (or the tablet's specialUse) refused: nothing else to try
        assertEquals(ServiceTypeRule.Refused.STOP, ServiceTypeRule.afterRefusal(null, ds, cd, waiting = 2))
        assertEquals(ServiceTypeRule.Refused.STOP, ServiceTypeRule.afterRefusal(null, special, cd, waiting = 2))
    }

    @Test fun connectedDeviceWithOwnMarksOnlyStopsAndLeavesItsNotification() {
        val cd = "connectedDevice"; val ds = "dataSync"
        // Android 14, no "alarms & reminders", the battery not unrestricted: the window ended (an inexact alarm, the minute's tick),
        // only own marks wait, and the type may not change from here
        val may = ServiceTypeRule.mayChange(34, visible = false, exempt = false, unrestricted = false)
        assertFalse(may)
        assertEquals(cd, ServiceTypeRule.pick(cd, ds, may))
        // the manager's decision (24.11): not connectedDevice with the radio off: stop, the notification stays while the marks wait
        assertEquals(ServiceTypeRule.Refused.STOP_KEEP_NOTE, ServiceTypeRule.afterRefusal(cd, ds, cd, waiting = 2))
        // a new service whose first startForeground was refused (Android 15, dataSync's time used up) while marks wait: it stops,
        // and the notification left on screen stays (onDestroy removes it only once nothing waits: the same LeftNote rule)
        assertEquals(ServiceTypeRule.Refused.STOP, ServiceTypeRule.afterRefusal(null, ds, cd, waiting = 2))
        assertEquals(LeftNote.Do.UPDATE, LeftNote.of(running = false, onScreen = true, waiting = 2))
        // a status with nothing waiting that came between stopKeepingNote and onDestroy posted it again: onDestroy removes it
        assertEquals(LeftNote.Do.REMOVE, LeftNote.of(running = false, onScreen = true, waiting = 0))
        // nothing waits: plainly stop, no notification
        assertEquals(ServiceTypeRule.Refused.STOP, ServiceTypeRule.afterRefusal(cd, ds, cd, waiting = 0))
        // Android 15: dataSync's 6 hours are up (onTimeout): the same rule
        assertEquals(ServiceTypeRule.Refused.STOP_KEEP_NOTE, ServiceTypeRule.afterTimeout(waiting = 3))
        assertEquals(ServiceTypeRule.Refused.STOP, ServiceTypeRule.afterTimeout(waiting = 0))
        // the notification it left: follows the marks, and goes once HeartbeatJob sent them; the service's own one is not touched
        assertEquals(LeftNote.Do.UPDATE, LeftNote.of(running = false, onScreen = true, waiting = 2))
        assertEquals(LeftNote.Do.REMOVE, LeftNote.of(running = false, onScreen = true, waiting = 0))
        assertEquals(LeftNote.Do.NOTHING, LeftNote.of(running = false, onScreen = false, waiting = 2))
        assertEquals(LeftNote.Do.NOTHING, LeftNote.of(running = true, onScreen = true, waiting = 0))
    }

    @Test fun outOfTheScreenTheRadioWorksOnlyUnderConnectedDevice() {
        // a window, the service connectedDevice (or no types: before Android 10): the radio
        assertTrue(MeshMode.of(true, true, true, true, false, 0, 0, null, serviceRadio = true).radio)
        // a window, but the service is dataSync (connectedDevice refused, or not allowed to change), or none: no radio in the background
        val m = MeshMode.of(true, true, true, true, false, 2, 0, null, serviceRadio = false)
        assertFalse(m.radio)
        assertTrue(m.service && m.connectedDevice)          // it still wants connectedDevice: it moves the next time it may
        // on screen: the radio, whatever the service
        assertTrue(MeshMode.of(true, true, true, true, true, 0, 0, null, serviceRadio = false).radio)
        assertTrue(MeshMode.of(true, true, true, false, true, 0, 0, null, serviceRadio = false).radio)
    }

    @Test fun onlyTheServersOwnTimeCountsAsInternet() {
        assertTrue(ServerTime.answered(200, "{\"serverTime\":\"2026-11-24T10:00:00.000Z\"}"))
        assertFalse(ServerTime.answered(200, "<html>Sign in to the Wi-Fi</html>"))      // a captive portal
        assertFalse(ServerTime.answered(200, "{\"serverTime\":\"soon\"}"))
        assertFalse(ServerTime.answered(200, null))
        assertFalse(ServerTime.answered(404, "{\"serverTime\":\"2026-11-24T10:00:00.000Z\"}"))
        assertFalse(ServerTime.answered(-1, null))
    }

    @Test fun aDeliveryThatNeverEndedDoesNotBlockForEver() {
        val g = RelayGate()
        assertTrue(g.tryStart(T0))
        assertTrue(g.blocked(T0 + 60_000))
        assertFalse(g.tryStart(T0 + 60_000))
        // its answer never came back: after STUCK_MS a new one may start
        assertTrue(g.tryStart(T0 + RelayGate.STUCK_MS))
        g.finish()
        assertFalse(g.busy)
        assertTrue(g.tryStart(T0 + RelayGate.STUCK_MS + 1))
    }

    @Test fun backoffAndTheSignedTexts() {
        assertEquals(30_000L, RelayBackoff.after(1))
        assertEquals(60_000L, RelayBackoff.after(2))
        assertEquals(10 * min, RelayBackoff.after(9))
        val p = RelayApi.payload(listOf(TestServer.item("tab-1")))
        assertTrue(JSONObject(p).getJSONArray("items").length() == 1)
        assertEquals("rishum-mesh-relay|dev-1|17|$p", RelayApi.relayText("dev-1", 17, p))
        assertEquals("rishum-mesh-carry|X|Y|17|$p", RelayApi.carryText("X", "Y", 17, p))
        val body = JSONObject(RelayApi.carryBody("X", "Y", 17, p, "sig"))
        assertEquals("X", body.getJSONObject("key").getString("x"))
        assertEquals(p, body.getString("payload"))
        assertEquals("dev-1", JSONObject(RelayApi.relayBody("dev-1", 17, p, "sig")).getString("deviceId"))
    }
}
