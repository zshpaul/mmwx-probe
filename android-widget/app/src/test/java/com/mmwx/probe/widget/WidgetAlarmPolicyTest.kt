package com.mmwx.probe.widget

import com.mmwx.probe.widget.worker.WidgetAlarmScheduler
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WidgetAlarmPolicyTest {
    @Test fun computesChainedNextTriggerFromInterval() {
        val base = 1_000_000L
        assertEquals(base + 15 * 60_000L, WidgetAlarmScheduler.computeNextTriggerMs(base, 15))
        assertEquals(base + 15 * 60_000L, WidgetAlarmScheduler.computeNextTriggerMs(base, 5))
        assertEquals(base + 60 * 60_000L, WidgetAlarmScheduler.computeNextTriggerMs(base, 60))
    }

    @Test fun resolvesMinimumIntervalOrNullWhenNoActiveWidgets() {
        assertNull(WidgetAlarmScheduler.resolveKindIntervalMinutes(emptyList()))
        assertEquals(15, WidgetAlarmScheduler.resolveKindIntervalMinutes(listOf(60, 15, 30)))
        assertEquals(15, WidgetAlarmScheduler.resolveKindIntervalMinutes(listOf(10)))
        assertEquals(60, WidgetAlarmScheduler.resolveKindIntervalMinutes(listOf(60)))
    }

    @Test fun skipsDuplicateRefreshOnlyWithinWindowWithCacheAndNonForce() {
        val last = 10_000_000L
        assertTrue(
            WidgetAlarmScheduler.shouldSkipDuplicateRefresh(
                lastSuccessMs = last,
                nowMs = last + 119_999L,
                hasDisplayCache = true,
                force = false,
            ),
        )
        assertFalse(
            WidgetAlarmScheduler.shouldSkipDuplicateRefresh(
                lastSuccessMs = last,
                nowMs = last + 120_000L,
                hasDisplayCache = true,
                force = false,
            ),
        )
        assertFalse(
            WidgetAlarmScheduler.shouldSkipDuplicateRefresh(
                lastSuccessMs = last,
                nowMs = last + 10_000L,
                hasDisplayCache = true,
                force = true,
            ),
        )
        assertFalse(
            WidgetAlarmScheduler.shouldSkipDuplicateRefresh(
                lastSuccessMs = last,
                nowMs = last + 10_000L,
                hasDisplayCache = false,
                force = false,
            ),
        )
        assertFalse(
            WidgetAlarmScheduler.shouldSkipDuplicateRefresh(
                lastSuccessMs = last,
                nowMs = last - 1_000L,
                hasDisplayCache = true,
                force = false,
            ),
        )
    }

    @Test fun preservesHealthyAlarmOnOrdinaryUpdateAndReschedulesWhenNeeded() {
        assertFalse(
            WidgetAlarmScheduler.shouldRescheduleAlarm(
                pendingIntentExists = true,
                savedIntervalMinutes = 15,
                targetIntervalMinutes = 15,
                savedTriggerElapsedMs = 200_000L,
                nowElapsedMs = 100_000L,
                forceReschedule = false,
            ),
        )
        assertTrue(
            WidgetAlarmScheduler.shouldRescheduleAlarm(
                pendingIntentExists = false,
                savedIntervalMinutes = 15,
                targetIntervalMinutes = 15,
                savedTriggerElapsedMs = 200_000L,
                nowElapsedMs = 100_000L,
                forceReschedule = false,
            ),
        )
        assertTrue(
            WidgetAlarmScheduler.shouldRescheduleAlarm(
                pendingIntentExists = true,
                savedIntervalMinutes = 15,
                targetIntervalMinutes = 30,
                savedTriggerElapsedMs = 200_000L,
                nowElapsedMs = 100_000L,
                forceReschedule = false,
            ),
        )
        assertTrue(
            WidgetAlarmScheduler.shouldRescheduleAlarm(
                pendingIntentExists = true,
                savedIntervalMinutes = 15,
                targetIntervalMinutes = 15,
                savedTriggerElapsedMs = 90_000L,
                nowElapsedMs = 100_000L,
                forceReschedule = false,
            ),
        )
        assertTrue(
            WidgetAlarmScheduler.shouldRescheduleAlarm(
                pendingIntentExists = true,
                savedIntervalMinutes = 15,
                targetIntervalMinutes = 15,
                savedTriggerElapsedMs = 200_000L,
                nowElapsedMs = 100_000L,
                forceReschedule = true,
            ),
        )
    }
}
