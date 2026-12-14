package com.mmwx.probe.widget

import androidx.work.ExistingPeriodicWorkPolicy
import com.mmwx.probe.widget.worker.periodicWidgetPolicy
import org.junit.Assert.assertEquals
import org.junit.Test

class PeriodicWidgetPolicyTest {
    @Test fun rebindPreservesNextRun() {
        assertEquals(ExistingPeriodicWorkPolicy.KEEP, periodicWidgetPolicy(false))
    }

    @Test fun savingIntervalReplacesOldSchedule() {
        assertEquals(ExistingPeriodicWorkPolicy.CANCEL_AND_REENQUEUE, periodicWidgetPolicy(true))
    }
}
