package org.kvutza.rishum.kiosk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** APK 1.7.0 (the user's decision): Bluetooth on, and out of Settings' reach, exactly while a managed tablet is locked (KioskRule.kt) */
class KioskRuleTest {
    private val now = 1_800_000_000_000L
    private val off = KioskRule.BT_STATE_OFF
    private val turningOn = 11      // BluetoothAdapter.STATE_TURNING_ON
    private val on = 12             // BluetoothAdapter.STATE_ON
    private val turningOff = 13     // BluetoothAdapter.STATE_TURNING_OFF

    private fun locked(releasedUntil: Long = 0, owner: Boolean = true, wanted: Boolean = true) =
        KioskRule.locked(owner, wanted, releasedUntil, now)

    @Test fun theStateConstantIsAndroids() {
        assertEquals(10, KioskRule.BT_STATE_OFF)    // BluetoothAdapter.STATE_OFF
    }

    @Test fun lockedTabletKeepsBluetoothOnAndBlocksSettings() {
        val l = locked()
        assertTrue(l)
        assertTrue(KioskRule.restrictBluetooth(l))
        // off (the state at the lock, after a reboot, or turned off while locked): on again
        assertTrue(KioskRule.turnBluetoothOn(l, off, lastTry = 0, now = now))
        // on, or on its way: nothing to do
        assertFalse(KioskRule.turnBluetoothOn(l, on, 0, now))
        assertFalse(KioskRule.turnBluetoothOn(l, turningOn, 0, now))
        // turning off: OFF follows, and that broadcast turns it on
        assertFalse(KioskRule.turnBluetoothOn(l, turningOff, 0, now))
        // a tablet without Bluetooth (or a state that cannot be read)
        assertFalse(KioskRule.turnBluetoothOn(l, null, 0, now))
    }

    @Test fun releaseLiftsBoth() {
        // released from the devices screen or with the local code: the same releasedUntil, whatever the source
        val l = locked(releasedUntil = now + 30 * 60_000)
        assertFalse(l)
        assertFalse(KioskRule.restrictBluetooth(l))
        // turned off while released: stays off
        assertFalse(KioskRule.turnBluetoothOn(l, off, 0, now))
    }

    @Test fun relockPutsBothBack() {
        // "lock now", a relock from the devices screen (releasedUntil back to 0), or the release's time is up (also before the
        // minute's check relocks it: the time alone counts)
        for (until in listOf(0L, now, now - 1)) {
            val l = locked(releasedUntil = until)
            assertTrue("releasedUntil=$until", l)
            assertTrue(KioskRule.restrictBluetooth(l))
            assertTrue(KioskRule.turnBluetoothOn(l, off, 0, now))
        }
    }

    @Test fun turnedOffWhileLockedIsTurnedOnAgainButNotHammered() {
        val l = locked()
        val tried = now - 1_000
        // a broadcast and the minute's tick together, or an adapter that keeps failing: not again within 5 seconds
        assertFalse(KioskRule.turnBluetoothOn(l, off, lastTry = tried, now = now))
        assertTrue(KioskRule.turnBluetoothOn(l, off, lastTry = now - KioskRule.BT_RETRY_MS, now = now))
        assertTrue(KioskRule.turnBluetoothOn(l, off, lastTry = now - 60_000, now = now))
        // the clock went back: not stuck
        assertTrue(KioskRule.turnBluetoothOn(l, off, lastTry = now + 3_600_000, now = now))
    }

    @Test fun offAgainWithinTheWindowIsTriedOnceItPassesNotAtTheMinute() {
        val l = locked()
        // tried 1 second ago and off again (its broadcast came inside the 5 seconds): one more try in 4 seconds
        val tried = now - 1_000
        assertFalse(KioskRule.turnBluetoothOn(l, off, lastTry = tried, now = now))
        assertEquals(4_000L, KioskRule.bluetoothRetryIn(l, off, lastTry = tried, now = now))
        assertEquals(KioskRule.BT_RETRY_MS, KioskRule.bluetoothRetryIn(l, off, lastTry = now, now = now))
        // when that try runs, it may turn it on, and nothing more waits
        val later = now + 4_000
        assertTrue(KioskRule.turnBluetoothOn(l, off, lastTry = tried, now = later))
        assertNull(KioskRule.bluetoothRetryIn(l, off, lastTry = tried, now = later))
        // a try may run now (none yet, past the window, the clock went back): no delayed one
        assertNull(KioskRule.bluetoothRetryIn(l, off, lastTry = 0, now = now))
        assertNull(KioskRule.bluetoothRetryIn(l, off, lastTry = now - 60_000, now = now))
        assertNull(KioskRule.bluetoothRetryIn(l, off, lastTry = now + 3_600_000, now = now))
        // nothing to turn on: on, on its way, turning off (OFF follows, with its own broadcast), no Bluetooth
        for (s in listOf(on, turningOn, turningOff, null)) assertNull("state=$s", KioskRule.bluetoothRetryIn(l, s, lastTry = tried, now = now))
        // released, not the owner, or a tablet without the lock: never
        assertNull(KioskRule.bluetoothRetryIn(locked(releasedUntil = now + 60_000), off, lastTry = tried, now = now))
        assertNull(KioskRule.bluetoothRetryIn(locked(owner = false), off, lastTry = tried, now = now))
        assertNull(KioskRule.bluetoothRetryIn(locked(wanted = false), off, lastTry = tried, now = now))
    }

    @Test fun notAKioskNothing() {
        // not the device owner (a phone, a tablet that is not managed, or after "remove the lock for good")
        val notOwner = locked(owner = false)
        assertFalse(notOwner)
        assertFalse(KioskRule.restrictBluetooth(notOwner))
        assertFalse(KioskRule.turnBluetoothOn(notOwner, off, 0, now))
        // a managed tablet the QR code set up without the lock ("kiosk": "false")
        val noKiosk = locked(wanted = false)
        assertFalse(noKiosk)
        assertFalse(KioskRule.restrictBluetooth(noKiosk))
        assertFalse(KioskRule.turnBluetoothOn(noKiosk, off, 0, now))
    }
}
