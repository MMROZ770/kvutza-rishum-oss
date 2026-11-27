package org.kvutza.rishum

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.kvutza.rishum.JobPlan.Plan

/**
 * Round 22 (APK 1.6.1, a review finding): the phone's report job with marks waiting and no network neither listened nor had a
 * time limit, so it ran until Android stopped it. Offline it now ends at once, and with marks waiting a run follows once there
 * is a network.
 * APK 1.7.0 (the S24 test): "a network" is the one Android gives the job (JobParameters.getNetwork), not the app's own view.
 */
class JobPlanTest {
    @Test fun offlineEndsAtOnce() {
        assertEquals(Plan.RETRY_OFFLINE, JobPlan.plan(waiting = 3, hasNetwork = false))
        assertEquals(Plan.NONE_OFFLINE, JobPlan.plan(waiting = 0, hasNetwork = false))
    }

    @Test fun onlineReportsAndSendsWhatWaits() {
        assertEquals(Plan.SEND_AND_REPORT, JobPlan.plan(waiting = 1, hasNetwork = true))
        assertEquals(Plan.REPORT, JobPlan.plan(waiting = 0, hasNetwork = true))
    }

    /**
     * APK 1.7.0: on the S24 the job got a network from Android while the app's process still said "offline" (Net.online, an old
     * value), and it ended within 12ms with nothing reported. The plan now follows the job's network; the app's view does not
     * enter it, and while the job holds a network the report may go out whatever that view says (Net.usable).
     */
    @Test fun theJobsNetworkDecides() {
        val appOnline = false                                   // the old value in the process
        val jobNetwork = true                                   // JobParameters.getNetwork() != null
        assertEquals(Plan.REPORT, JobPlan.plan(waiting = 0, hasNetwork = jobNetwork))
        assertEquals(Plan.SEND_AND_REPORT, JobPlan.plan(waiting = 2, hasNetwork = jobNetwork))
        assertTrue(NetRule.usable(online = appOnline, jobHasNetwork = jobNetwork))
        // no network for the job (getNetwork() is null): done at once, whatever the app thinks
        assertEquals(Plan.NONE_OFFLINE, JobPlan.plan(waiting = 0, hasNetwork = false))
        assertEquals(Plan.RETRY_OFFLINE, JobPlan.plan(waiting = 2, hasNetwork = false))
    }

    /** APK 1.7.0 (review): the report of a run Android stopped, ending while a later run is in progress, is not that run's */
    @Test fun aStoppedRunsReportIsNotTheNextRuns() {
        val stopped = Any()
        val next = Any()
        assertTrue(JobPlan.sameRun(current = next, sentBy = next))        // this run's own report
        assertFalse(JobPlan.sameRun(current = next, sentBy = stopped))    // the stopped run's report, late
        assertFalse(JobPlan.sameRun(current = null, sentBy = stopped))    // no run in progress
    }

    /** APK 1.6.2: a report that hears "revoked" sends first and deletes after; the job keeps running (and its network) until then */
    @Test fun theJobEndsOnlyAfterItsReport() {
        // the minute for sending is up, but the report (sending first, then the wipe) is not over: the job goes on
        assertFalse(JobPlan.finish(reported = false, waiting = 2, timeUp = true))
        assertFalse(JobPlan.finish(reported = false, waiting = 0, timeUp = true))
        // the report is over: nothing waits (sent, or deleted with the data), or the minute is up
        assertTrue(JobPlan.finish(reported = true, waiting = 0, timeUp = false))
        assertTrue(JobPlan.finish(reported = true, waiting = 3, timeUp = true))
        // still sending within the minute
        assertFalse(JobPlan.finish(reported = true, waiting = 3, timeUp = false))
    }
}
