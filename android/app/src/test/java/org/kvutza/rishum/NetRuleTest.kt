package org.kvutza.rishum

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * APK 1.7.0 (the S24 test, Android 15): the phone's report job ended at once because the app's own view of the network (Net.online)
 * was an old "offline", while Android had just opened the network to the job. A network the job holds counts now (Net.kt).
 */
class NetRuleTest {
    @Test fun aNetworkTheJobHoldsCounts() {
        assertTrue(NetRule.usable(online = false, jobHasNetwork = true))      // the S24 case: the old "offline" does not stop it
        assertTrue(NetRule.usable(online = true, jobHasNetwork = false))      // a tablet, or the phone on screen: as before
        assertTrue(NetRule.usable(online = true, jobHasNetwork = true))
        assertFalse(NetRule.usable(online = false, jobHasNetwork = false))    // really offline: nothing is tried
    }

    /** the process is bound to the job's network only while that is the default network */
    @Test fun theBindingGoesWhenTheDefaultNetworkMoves() {
        assertFalse(NetRule.unbind(bound = null, defaultNow = "wifi"))         // not bound (a tablet, or no job): nothing
        assertFalse(NetRule.unbind(bound = null, defaultNow = null))
        assertFalse(NetRule.unbind(bound = "wifi", defaultNow = "wifi"))       // the same network (a signal change): stays
        assertTrue(NetRule.unbind(bound = "wifi", defaultNow = "cellular"))    // Wi-Fi went, the default is now another one
        assertTrue(NetRule.unbind(bound = "wifi", defaultNow = null))          // no default network at all
    }

    /**
     * APK 1.7.0 (review): the job's network itself goes too when the default moves (Net.defaultIs), not only the binding: then
     * `usable` follows the app's view of the new default, and the requests go out on it
     */
    @Test fun theJobsNetworkGoesWhenTheDefaultMoves() {
        var jobNetwork: String? = "wifi"
        if (NetRule.unbind(jobNetwork, "cellular")) jobNetwork = null
        assertFalse(NetRule.usable(online = false, jobHasNetwork = jobNetwork != null))     // Wi-Fi gone, and no other network seen
        assertTrue(NetRule.usable(online = true, jobHasNetwork = jobNetwork != null))       // the new default has internet
        jobNetwork = "wifi"
        if (NetRule.unbind(jobNetwork, "wifi")) jobNetwork = null
        assertTrue(jobNetwork == "wifi")                                                     // the same network: it stays
    }
}
