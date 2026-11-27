package org.kvutza.rishum.kiosk

/**
 * The kiosk's decisions, without Android (JVM test: KioskRuleTest). Kiosk.isLocked uses [locked], so the test covers the real rule.
 *
 * Bluetooth (the user's decision, APK 1.7.0, the tablet edition): while a managed tablet is locked, Bluetooth stays on and Settings
 * may not change it (UserManager.DISALLOW_CONFIG_BLUETOOTH; not DISALLOW_BLUETOOTH, which turns it off). Only a release of the kiosk
 * (the devices screen's "release", or the local release code) lifts both; a personal code signs someone in and is no release. The
 * next lock puts both back. The phone edition is never the device owner, so none of this runs there.
 */
object KioskRule {
    /** BluetoothAdapter.STATE_OFF (the only state the kiosk acts on: TURNING_OFF is followed by OFF; ON and TURNING_ON need nothing) */
    const val BT_STATE_OFF = 10

    /** enable() at most this often (a broadcast and the minute's tick may come together; an adapter that keeps failing is not hammered) */
    const val BT_RETRY_MS = 5_000L

    /** Locked right now: the app is the device owner, the QR code wanted the lock, and no release is running (or its time is up). */
    fun locked(owner: Boolean, kioskWanted: Boolean, releasedUntil: Long, now: Long): Boolean =
        owner && kioskWanted && releasedUntil <= now

    /** Settings may not change Bluetooth (DISALLOW_CONFIG_BLUETOOTH): exactly while locked */
    fun restrictBluetooth(locked: Boolean): Boolean = locked

    /**
     * Turn the adapter on now: locked, the adapter is off, and the last try was more than [BT_RETRY_MS] ago.
     * state: BluetoothAdapter.getState(), or null when the tablet has no Bluetooth (or it cannot be read).
     */
    fun turnBluetoothOn(locked: Boolean, state: Int?, lastTry: Long, now: Long): Boolean =
        locked && state == BT_STATE_OFF && (lastTry == 0L || now - lastTry >= BT_RETRY_MS || now < lastTry)

    /**
     * Locked and off, but held back only by [BT_RETRY_MS] (it went off again within 5 seconds of a try, so its broadcast came inside
     * the window): the milliseconds until one more try may run, so it does not wait for the minute's tick. Null when nothing waits:
     * not locked, not off, or a try may run now.
     */
    fun bluetoothRetryIn(locked: Boolean, state: Int?, lastTry: Long, now: Long): Long? =
        if (locked && state == BT_STATE_OFF && !turnBluetoothOn(locked, state, lastTry, now)) BT_RETRY_MS - (now - lastTry) else null
}
