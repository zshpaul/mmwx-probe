package com.mmwx.probe.widget.worker

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import com.mmwx.probe.widget.data.QuotaConfigStore
import com.mmwx.probe.widget.data.WallosConfigStore
import com.mmwx.probe.widget.data.WidgetConfigStore
import com.mmwx.probe.widget.widget.CfmonitorWidgetProvider
import com.mmwx.probe.widget.widget.QuotaWidgetProvider
import com.mmwx.probe.widget.widget.WallosWidgetProvider

enum class WidgetKind(val requestCode: Int) {
    PROBE(4101),
    QUOTA(4102),
    WALLOS(4103),
}

internal object RefreshSyncStore {
    private const val PREFS_NAME = "widget_refresh_sync"

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private fun successKey(kind: WidgetKind, appWidgetId: Int) =
        "last_success_${kind.name}_$appWidgetId"

    fun getLastSuccessMs(context: Context, kind: WidgetKind, appWidgetId: Int): Long =
        prefs(context).getLong(successKey(kind, appWidgetId), 0L)

    fun recordSuccess(
        context: Context,
        kind: WidgetKind,
        appWidgetId: Int,
        nowMs: Long = System.currentTimeMillis(),
    ) {
        prefs(context).edit().putLong(successKey(kind, appWidgetId), nowMs).apply()
    }

    fun clearWidget(context: Context, kind: WidgetKind, appWidgetId: Int) {
        prefs(context).edit().remove(successKey(kind, appWidgetId)).apply()
    }

    internal fun getScheduledInterval(context: Context, kind: WidgetKind): Int =
        prefs(context).getInt("alarm_interval_${kind.name}", 0)

    internal fun getScheduledTriggerElapsed(context: Context, kind: WidgetKind): Long =
        prefs(context).getLong("alarm_trigger_${kind.name}", 0L)

    internal fun saveSchedule(context: Context, kind: WidgetKind, intervalMinutes: Int, triggerElapsedMs: Long) {
        prefs(context).edit()
            .putInt("alarm_interval_${kind.name}", intervalMinutes)
            .putLong("alarm_trigger_${kind.name}", triggerElapsedMs)
            .apply()
    }

    internal fun clearSchedule(context: Context, kind: WidgetKind) {
        prefs(context).edit()
            .remove("alarm_interval_${kind.name}")
            .remove("alarm_trigger_${kind.name}")
            .apply()
    }
}

object WidgetAlarmScheduler {
    const val ACTION_ALARM_REFRESH = "com.mmwx.probe.widget.ACTION_ALARM_REFRESH"
    const val EXTRA_WIDGET_KIND = "widget_kind"
    const val MIN_INTERVAL_MINUTES = 15
    const val WALLOS_INTERVAL_MINUTES = 60
    const val DEDUP_WINDOW_MS = 2 * 60_000L

    internal fun computeNextTriggerMs(nowMs: Long, intervalMinutes: Int): Long =
        nowMs + intervalMinutes.coerceAtLeast(MIN_INTERVAL_MINUTES) * 60_000L

    internal fun resolveKindIntervalMinutes(intervals: List<Int>): Int? =
        intervals.minOrNull()?.coerceAtLeast(MIN_INTERVAL_MINUTES)

    internal fun shouldSkipDuplicateRefresh(
        lastSuccessMs: Long,
        nowMs: Long,
        hasDisplayCache: Boolean,
        force: Boolean,
        dedupWindowMs: Long = DEDUP_WINDOW_MS,
    ): Boolean {
        if (force || !hasDisplayCache) return false
        if (lastSuccessMs <= 0L || nowMs < lastSuccessMs) return false
        return (nowMs - lastSuccessMs) < dedupWindowMs
    }

    internal fun shouldRescheduleAlarm(
        pendingIntentExists: Boolean,
        savedIntervalMinutes: Int,
        targetIntervalMinutes: Int,
        savedTriggerElapsedMs: Long,
        nowElapsedMs: Long,
        forceReschedule: Boolean,
    ): Boolean {
        if (forceReschedule || !pendingIntentExists) return true
        if (savedIntervalMinutes != targetIntervalMinutes) return true
        return savedTriggerElapsedMs <= nowElapsedMs
    }

    fun activeConfiguredIds(
        context: Context,
        kind: WidgetKind,
        excludeIds: IntArray = intArrayOf(),
    ): List<Int> {
        val manager = AppWidgetManager.getInstance(context)
        val provider = when (kind) {
            WidgetKind.PROBE -> ComponentName(context, CfmonitorWidgetProvider::class.java)
            WidgetKind.QUOTA -> ComponentName(context, QuotaWidgetProvider::class.java)
            WidgetKind.WALLOS -> ComponentName(context, WallosWidgetProvider::class.java)
        }
        val excluded = excludeIds.toSet()
        return manager.getAppWidgetIds(provider).filter { id ->
            if (id in excluded) return@filter false
            when (kind) {
                WidgetKind.PROBE -> WidgetConfigStore(context).getConfig(id) != null
                WidgetKind.QUOTA -> QuotaConfigStore(context, id).token != null
                WidgetKind.WALLOS -> WallosConfigStore(context, id).effectiveCredential != null
            }
        }
    }

    private fun configuredIntervals(
        context: Context,
        kind: WidgetKind,
        excludeIds: IntArray = intArrayOf(),
    ): List<Int> {
        val ids = activeConfiguredIds(context, kind, excludeIds)
        return when (kind) {
            WidgetKind.PROBE -> {
                val store = WidgetConfigStore(context)
                ids.mapNotNull { store.getConfig(it)?.refreshMinutes }
            }
            WidgetKind.QUOTA -> ids.mapNotNull { id ->
                val store = QuotaConfigStore(context, id)
                if (store.token != null) store.interval else null
            }
            WidgetKind.WALLOS -> ids.map { WALLOS_INTERVAL_MINUTES }
        }
    }

    private fun buildIntent(context: Context, kind: WidgetKind): Intent =
        Intent(context, WidgetAlarmReceiver::class.java).apply {
            action = ACTION_ALARM_REFRESH
            data = Uri.parse("mmwx://alarm/${kind.name}")
            putExtra(EXTRA_WIDGET_KIND, kind.name)
        }

    fun align(
        context: Context,
        kind: WidgetKind,
        forceReschedule: Boolean = false,
        excludeIds: IntArray = intArrayOf(),
    ) {
        val appContext = context.applicationContext
        val interval = resolveKindIntervalMinutes(configuredIntervals(appContext, kind, excludeIds))
        if (interval == null) {
            cancel(appContext, kind)
            return
        }

        val nowElapsed = SystemClock.elapsedRealtime()
        val intent = buildIntent(appContext, kind)
        val existingPending = PendingIntent.getBroadcast(
            appContext,
            kind.requestCode,
            intent,
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
        )
        val needsSchedule = shouldRescheduleAlarm(
            pendingIntentExists = existingPending != null,
            savedIntervalMinutes = RefreshSyncStore.getScheduledInterval(appContext, kind),
            targetIntervalMinutes = interval,
            savedTriggerElapsedMs = RefreshSyncStore.getScheduledTriggerElapsed(appContext, kind),
            nowElapsedMs = nowElapsed,
            forceReschedule = forceReschedule,
        )
        if (!needsSchedule) return

        val alarmManager = appContext.getSystemService(AlarmManager::class.java) ?: return
        val pending = PendingIntent.getBroadcast(
            appContext,
            kind.requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val triggerElapsed = computeNextTriggerMs(nowElapsed, interval)
        alarmManager.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerElapsed, pending)
        RefreshSyncStore.saveSchedule(appContext, kind, interval, triggerElapsed)
    }

    fun alignAll(context: Context, forceReschedule: Boolean = false) {
        for (kind in WidgetKind.entries) {
            align(context, kind, forceReschedule = forceReschedule)
        }
    }

    fun syncAfterDelete(context: Context, kind: WidgetKind, deletedIds: IntArray = intArrayOf()) {
        align(context, kind, forceReschedule = false, excludeIds = deletedIds)
    }

    fun cancel(context: Context, kind: WidgetKind) {
        val appContext = context.applicationContext
        val alarmManager = appContext.getSystemService(AlarmManager::class.java)
        val pending = PendingIntent.getBroadcast(
            appContext,
            kind.requestCode,
            buildIntent(appContext, kind),
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
        )
        if (pending != null) {
            alarmManager?.cancel(pending)
            pending.cancel()
        }
        RefreshSyncStore.clearSchedule(appContext, kind)
    }
}
