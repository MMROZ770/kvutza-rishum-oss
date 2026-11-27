package org.kvutza.rishum.mesh

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothGattServer
import android.bluetooth.BluetoothGattServerCallback
import android.bluetooth.BluetoothGattService
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.ParcelUuid
import android.util.Log
import java.util.UUID

/**
 * The mesh over Bluetooth Low Energy, directly (GATT), without Nearby Connections and without Google Play services (the plan, 2.2 to
 * 2.5). Every device is both sides at once:
 * - a peripheral: it advertises the mesh's service (legacy advertising, which every chip that can advertise offers) with its 8-byte
 *   advert in the scan response, and runs a GATT server with two characteristics: RX (the client writes, with a response) and TX
 *   (the server indicates, each one confirmed before the next).
 * - a central: it scans with a filter on the service (a scan without a filter stops while the screen is off), and connects to a peer
 *   when ConnectPolicy says so: MTU 517 asked, the services found, TX's indications on; then the link is ready.
 * Every callback is handed to the mesh thread (handler); nothing here decides anything. The permissions are checked by the caller
 * (Mesh.kt); a SecurityException (one taken away meanwhile) ends what it was doing, quietly.
 */
@SuppressLint("MissingPermission")
class BleMesh(private val ctx: Context, private val handler: Handler, private val listener: MeshTransport.Listener) : MeshTransport {
    private val manager: BluetoothManager? = ctx.getSystemService(BluetoothManager::class.java)
    private val adapter get() = manager?.adapter

    override val supported: Boolean = ctx.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE) && manager?.adapter != null
    override val enabled: Boolean get() = try { adapter?.isEnabled == true } catch (_: Exception) { false }
    override val canAdvertise: Boolean get() = try { enabled && adapter?.isMultipleAdvertisementSupported == true && adapter?.bluetoothLeAdvertiser != null } catch (_: Exception) { false }

    // ===== the peripheral: GATT server and advertising =====

    private var server: BluetoothGattServer? = null
    private var tx: BluetoothGattCharacteristic? = null
    private val inbound = HashMap<String, ServerLink>()
    private var advertising: Advert? = null
    private var advertiseCallback: AdvertiseCallback? = null

    private fun ensureServer(): Boolean {
        if (server != null) return true
        val s = try { manager?.openGattServer(ctx, serverCallback) } catch (e: Exception) { log("gatt server: ${e.javaClass.simpleName}"); null } ?: return false
        val service = BluetoothGattService(SERVICE, BluetoothGattService.SERVICE_TYPE_PRIMARY)
        service.addCharacteristic(BluetoothGattCharacteristic(RX, BluetoothGattCharacteristic.PROPERTY_WRITE, BluetoothGattCharacteristic.PERMISSION_WRITE))
        val t = BluetoothGattCharacteristic(TX, BluetoothGattCharacteristic.PROPERTY_INDICATE, BluetoothGattCharacteristic.PERMISSION_READ)
        t.addDescriptor(BluetoothGattDescriptor(CCCD, BluetoothGattDescriptor.PERMISSION_READ or BluetoothGattDescriptor.PERMISSION_WRITE))
        service.addCharacteristic(t)
        return try {
            if (!s.addService(service)) { s.close(); false } else { server = s; tx = t; true }
        } catch (e: Exception) { log("gatt service: ${e.javaClass.simpleName}"); try { s.close() } catch (_: Exception) { }; false }
    }

    override fun advertise(advert: Advert) {
        if (!ensureServer()) return
        val adv = try { adapter?.bluetoothLeAdvertiser } catch (_: Exception) { null } ?: return
        stopAdvertising()
        val settings = AdvertiseSettings.Builder().setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_BALANCED)
            .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_MEDIUM).setConnectable(true).setTimeout(0).build()
        // the advertisement: only the service (21 bytes with the flags); the scan response: the advert as the service's data (26 bytes)
        val data = AdvertiseData.Builder().addServiceUuid(ParcelUuid(SERVICE)).setIncludeDeviceName(false).setIncludeTxPowerLevel(false).build()
        val response = AdvertiseData.Builder().addServiceData(ParcelUuid(SERVICE), advert.encode()).setIncludeDeviceName(false).setIncludeTxPowerLevel(false).build()
        val cb = object : AdvertiseCallback() {
            override fun onStartFailure(errorCode: Int) { handler.post { log("advertise failed: $errorCode"); if (advertiseCallback === this) { advertiseCallback = null; advertising = null } } }
        }
        try {
            adv.startAdvertising(settings, data, response, cb)
            advertiseCallback = cb
            advertising = advert
        } catch (e: Exception) { log("advertise: ${e.javaClass.simpleName}") }
    }

    override fun stopAdvertising() {
        val cb = advertiseCallback ?: return
        advertiseCallback = null
        advertising = null
        try { adapter?.bluetoothLeAdvertiser?.stopAdvertising(cb) } catch (_: Exception) { }
    }

    val advertised: Advert? get() = advertising

    private inner class ServerLink(val device: BluetoothDevice) : FrameQueue(device.address) {
        var ready = false
        override fun sendNow(frame: ByteArray): Boolean {
            val s = server ?: return false
            val t = tx ?: return false
            return try {
                if (Build.VERSION.SDK_INT >= 33) s.notifyCharacteristicChanged(device, t, true, frame) == BluetoothGatt.GATT_SUCCESS
                else @Suppress("DEPRECATION") run { t.value = frame; s.notifyCharacteristicChanged(device, t, true) }
            } catch (_: Exception) { false }
        }
        override fun disconnect() { try { server?.cancelConnection(device) } catch (_: Exception) { } }
    }

    private fun closedInbound(address: String) {
        val l = inbound.remove(address) ?: return
        l.markClosed()
        if (l.ready) listener.onLinkClosed(l)
    }

    private val serverCallback = object : BluetoothGattServerCallback() {
        // Android tells a GATT server about every LE connection of the phone: a watch, earbuds, this app's own outgoing link. Such a
        // connection is kept here as a link that is not ready, and is never cancelled by this app; a link becomes the mesh's only when
        // the peer subscribes to TX (onDescriptorWriteRequest), and only those are ever closed from here.
        override fun onConnectionStateChange(device: BluetoothDevice, status: Int, newState: Int) {
            handler.post {
                if (newState == BluetoothProfile.STATE_CONNECTED) { if (!inbound.containsKey(device.address)) inbound[device.address] = ServerLink(device) }
                else if (newState == BluetoothProfile.STATE_DISCONNECTED) closedInbound(device.address)
            }
        }

        override fun onMtuChanged(device: BluetoothDevice, mtu: Int) { handler.post { inbound[device.address]?.mtu = mtu } }

        override fun onDescriptorWriteRequest(device: BluetoothDevice, requestId: Int, descriptor: BluetoothGattDescriptor, preparedWrite: Boolean,
                                              responseNeeded: Boolean, offset: Int, value: ByteArray?) {
            val ok = descriptor.uuid == CCCD && descriptor.characteristic?.uuid == TX && !preparedWrite
            try { if (responseNeeded) server?.sendResponse(device, requestId, if (ok) BluetoothGatt.GATT_SUCCESS else BluetoothGatt.GATT_REQUEST_NOT_SUPPORTED, offset, value) } catch (_: Exception) { }
            if (!ok) return
            val on = value != null && value.contentEquals(BluetoothGattDescriptor.ENABLE_INDICATION_VALUE)
            handler.post {
                val l = inbound.getOrPut(device.address) { ServerLink(device) }
                // at most MAX_INBOUND exchanges at once: one more is not taken (its client gives up when nothing comes)
                if (on && !l.ready && inbound.values.count { it.ready } < MAX_INBOUND) { l.ready = true; listener.onLinkOpen(l, false) }
            }
        }

        override fun onDescriptorReadRequest(device: BluetoothDevice, requestId: Int, offset: Int, descriptor: BluetoothGattDescriptor) {
            try { server?.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, 0, BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE) } catch (_: Exception) { }
        }

        override fun onCharacteristicWriteRequest(device: BluetoothDevice, requestId: Int, characteristic: BluetoothGattCharacteristic, preparedWrite: Boolean,
                                                  responseNeeded: Boolean, offset: Int, value: ByteArray?) {
            val ok = characteristic.uuid == RX && !preparedWrite && offset == 0 && value != null
            try { if (responseNeeded) server?.sendResponse(device, requestId, if (ok) BluetoothGatt.GATT_SUCCESS else BluetoothGatt.GATT_REQUEST_NOT_SUPPORTED, 0, null) } catch (_: Exception) { }
            if (!ok) return
            val frame = value!!.copyOf()
            handler.post { inbound[device.address]?.takeIf { it.ready }?.let { listener.onLinkFrame(it, frame) } }
        }

        override fun onNotificationSent(device: BluetoothDevice, status: Int) {
            handler.post { inbound[device.address]?.sent(status == BluetoothGatt.GATT_SUCCESS) }
        }
    }

    // ===== the central: scanning and one outgoing link at a time =====

    private var scanCallback: ScanCallback? = null
    private val seen = LinkedHashMap<String, BluetoothDevice>()
    private val scanStarts = ArrayDeque<Long>()
    override val scanning: Boolean get() = scanCallback != null
    private var outbound: ClientLink? = null

    override fun scan(lowLatency: Boolean) {
        val scanner = try { adapter?.bluetoothLeScanner } catch (_: Exception) { null } ?: return
        // Android refuses a sixth scan start within 30 seconds (and the app is then blocked for a while): at most four
        val now = System.currentTimeMillis()
        while (scanStarts.isNotEmpty() && now - scanStarts.first() > 30_000) scanStarts.removeFirst()
        if (scanStarts.size >= 4) return
        stopScan()
        val settings = ScanSettings.Builder()
            .setScanMode(if (lowLatency) ScanSettings.SCAN_MODE_LOW_LATENCY else ScanSettings.SCAN_MODE_BALANCED)
            .setCallbackType(ScanSettings.CALLBACK_TYPE_ALL_MATCHES).setReportDelay(0).build()
        val filters = listOf(ScanFilter.Builder().setServiceUuid(ParcelUuid(SERVICE)).build())
        val cb = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult) { seenResult(result) }
            override fun onBatchScanResults(results: MutableList<ScanResult>) { results.forEach(::seenResult) }
            override fun onScanFailed(errorCode: Int) { handler.post { log("scan failed: $errorCode"); if (scanCallback === this) scanCallback = null } }
        }
        try {
            scanner.startScan(filters, settings, cb)
            scanCallback = cb
            scanStarts.addLast(now)
        } catch (e: Exception) { log("scan: ${e.javaClass.simpleName}") }
    }

    private fun seenResult(r: ScanResult) {
        val device = r.device ?: return
        val advert = Advert.decode(r.scanRecord?.getServiceData(ParcelUuid(SERVICE)))
        handler.post {
            seen.remove(device.address)
            seen[device.address] = device
            while (seen.size > 64) seen.remove(seen.keys.first())
            listener.onPeerSeen(device.address, advert)
        }
    }

    override fun stopScan() {
        val cb = scanCallback ?: return
        scanCallback = null
        try { adapter?.bluetoothLeScanner?.stopScan(cb) } catch (_: Exception) { }
    }

    private inner class ClientLink(val device: BluetoothDevice) : FrameQueue(device.address) {
        var gatt: BluetoothGatt? = null
        var rx: BluetoothGattCharacteristic? = null
        var ready = false
        override fun sendNow(frame: ByteArray): Boolean {
            val g = gatt ?: return false
            val c = rx ?: return false
            return try {
                if (Build.VERSION.SDK_INT >= 33) g.writeCharacteristic(c, frame, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT) == BluetoothGatt.GATT_SUCCESS
                else @Suppress("DEPRECATION") run { c.writeType = BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT; c.value = frame; g.writeCharacteristic(c) }
            } catch (_: Exception) { false }
        }
        override fun disconnect() { try { gatt?.disconnect() } catch (_: Exception) { }; finishClient(this) }
    }

    override fun connect(address: String): Boolean {
        if (outbound != null || inbound[address]?.ready == true) return false
        val device = seen[address] ?: return false
        val link = ClientLink(device)
        outbound = link
        val g = try { device.connectGatt(ctx, false, clientCallback, BluetoothDevice.TRANSPORT_LE) } catch (e: Exception) { log("connect: ${e.javaClass.simpleName}"); null }
        if (g == null) { outbound = null; return false }
        link.gatt = g
        handler.postDelayed({ if (outbound === link && !link.ready) { log("connect: no link in time"); link.close() } }, CONNECT_TIMEOUT_MS)
        return true
    }

    private fun finishClient(link: ClientLink) {
        if (outbound !== link) return
        outbound = null
        link.markClosed()
        try { link.gatt?.close() } catch (_: Exception) { }
        if (link.ready) listener.onLinkClosed(link)
    }

    private fun discover(link: ClientLink, g: BluetoothGatt) {
        if (link.ready || link.closed) return
        try { if (!g.discoverServices()) link.close() } catch (_: Exception) { link.close() }
    }

    private val clientCallback = object : BluetoothGattCallback() {
        override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
            handler.post {
                val link = outbound?.takeIf { it.gatt === gatt } ?: run { try { gatt.close() } catch (_: Exception) { }; return@post }
                if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                    // MTU 517 (up to 512 bytes a frame); a stack that never answers: on with the default after a moment
                    val asked = try { gatt.requestMtu(517) } catch (_: Exception) { false }
                    if (!asked) discover(link, gatt) else handler.postDelayed({ if (link.mtu == 23) discover(link, gatt) }, 3_000)
                } else finishClient(link)
            }
        }

        override fun onMtuChanged(gatt: BluetoothGatt, mtu: Int, status: Int) {
            handler.post {
                val link = outbound?.takeIf { it.gatt === gatt } ?: return@post
                if (link.mtu != 23) return@post
                link.mtu = if (status == BluetoothGatt.GATT_SUCCESS) mtu.coerceAtLeast(23) else 24     // 24: "answered" (not 23 again)
                discover(link, gatt)
            }
        }

        override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
            handler.post {
                val link = outbound?.takeIf { it.gatt === gatt } ?: return@post
                if (link.mtu == 24) link.mtu = 23
                val service = gatt.getService(SERVICE)
                val rx = service?.getCharacteristic(RX)
                val t = service?.getCharacteristic(TX)
                val cccd = t?.getDescriptor(CCCD)
                if (status != BluetoothGatt.GATT_SUCCESS || rx == null || t == null || cccd == null) { link.close(); return@post }
                link.rx = rx
                try {
                    gatt.setCharacteristicNotification(t, true)
                    val ok = if (Build.VERSION.SDK_INT >= 33) gatt.writeDescriptor(cccd, BluetoothGattDescriptor.ENABLE_INDICATION_VALUE) == BluetoothGatt.GATT_SUCCESS
                        else @Suppress("DEPRECATION") run { cccd.value = BluetoothGattDescriptor.ENABLE_INDICATION_VALUE; gatt.writeDescriptor(cccd) }
                    if (!ok) link.close()
                } catch (_: Exception) { link.close() }
            }
        }

        override fun onDescriptorWrite(gatt: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) {
            handler.post {
                val link = outbound?.takeIf { it.gatt === gatt } ?: return@post
                if (status != BluetoothGatt.GATT_SUCCESS) { link.close(); return@post }
                if (!link.ready) { link.ready = true; listener.onLinkOpen(link, true) }
            }
        }

        override fun onCharacteristicWrite(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic, status: Int) {
            handler.post { outbound?.takeIf { it.gatt === gatt }?.sent(status == BluetoothGatt.GATT_SUCCESS) }
        }

        // Android 13+
        override fun onCharacteristicChanged(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic, value: ByteArray) {
            if (characteristic.uuid != TX) return
            val frame = value.copyOf()
            handler.post { outbound?.takeIf { it.gatt === gatt && it.ready }?.let { listener.onLinkFrame(it, frame) } }
        }

        // Android 12 and older (the value must be copied at once: the characteristic is reused)
        @Deprecated("Android 12 and older")
        override fun onCharacteristicChanged(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic) {
            if (Build.VERSION.SDK_INT >= 33 || characteristic.uuid != TX) return
            @Suppress("DEPRECATION") val frame = characteristic.value?.copyOf() ?: return
            handler.post { outbound?.takeIf { it.gatt === gatt && it.ready }?.let { listener.onLinkFrame(it, frame) } }
        }
    }

    /**
     * Everything off. Every link of the mesh is reported closed (onLinkClosed, on the mesh thread after this returns), also the
     * inbound ones: the server is closed here, so its own callback would never come for them (Bluetooth turned off mid-exchange).
     */
    override fun stop() {
        stopScan()
        stopAdvertising()
        outbound?.close()
        val ours = inbound.values.filter { it.ready }                     // only the mesh's own links (see serverCallback)
        for (l in ours) l.close()
        inbound.clear()
        try { server?.close() } catch (_: Exception) { }
        server = null
        tx = null
        for (l in ours) { l.markClosed(); handler.post { listener.onLinkClosed(l) } }
    }

    val linkCount: Int get() = inbound.values.count { it.ready } + (if (outbound?.ready == true) 1 else 0)
    val busyOutbound: Boolean get() = outbound != null

    /** frames go out one at a time: the next after the stack acknowledged the last (a write's response, an indication's confirmation) */
    abstract class FrameQueue(override val address: String) : MeshLink {
        override var mtu: Int = 23
        private val queue = ArrayDeque<ByteArray>()
        private var busy = false
        private var closing = false
        var closed = false
            private set

        abstract fun sendNow(frame: ByteArray): Boolean
        abstract fun disconnect()

        override fun write(frame: ByteArray) { if (!closed) { queue.addLast(frame); pump() } }

        private fun pump() {
            if (closed || busy) return
            val next = queue.removeFirstOrNull()
            if (next == null) { if (closing) close(); return }
            busy = true
            if (!sendNow(next)) { busy = false; close() }
        }

        fun sent(ok: Boolean) { busy = false; if (ok) pump() else close() }
        override fun closeWhenFlushed() { closing = true; pump() }
        override fun close() { if (closed) return; closed = true; queue.clear(); disconnect() }
        fun markClosed() { closed = true; queue.clear() }
    }

    companion object {
        /** the mesh's GATT service and its two characteristics (fixed: the scan filter looks for the service) */
        val SERVICE: UUID = UUID.fromString("6d2c0a10-5b8e-4c1e-9a3f-7e1b2d4c5a60")
        val RX: UUID = UUID.fromString("6d2c0a11-5b8e-4c1e-9a3f-7e1b2d4c5a60")
        val TX: UUID = UUID.fromString("6d2c0a12-5b8e-4c1e-9a3f-7e1b2d4c5a60")
        val CCCD: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")
        const val MAX_INBOUND = 3
        const val CONNECT_TIMEOUT_MS = 15_000L
        private fun log(s: String) = Log.i("RishumMesh", s)
    }
}
