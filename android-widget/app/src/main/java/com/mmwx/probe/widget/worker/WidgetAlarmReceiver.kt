package com.mmwx.probe.widget.worker

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.mmwx.probe.widget.data.QuotaConfigStore
import com.mmwx.probe.widget.data.WallosConfigStore
import com.mmwx.probe.widget.data.WidgetConfigStore
import com.mmwx.probe.widget.widget.QuotaWidgetProvider
import com.mmwx.probe.widget.widget.WallosWidgetProvider
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

class WidgetAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val appContext = context.applicationContext
        when (intent.action) {
            WidgetAlarmScheduler.ACTION_ALARM_REFRESH -> {
                val kindName = intent.getStringExtra(WidgetAlarmScheduler.EXTRA_WIDGET_KIND) ?: return
                val kind = runCatching { WidgetKind.valueOf(kindName) }.getOrNull() ?: return
                val pendingResult = goAsync()
                CoroutineScope(SupervisorJob() + Dispatchers.IO).launch {
                    try {
                        if (WidgetAlarmScheduler.activeConfiguredIds(appContext, kind).isNotEmpty()) {
                            withTimeoutOrNull(8_500L) {
                                when (kind) {
                                    WidgetKind.PROBE -> WidgetRefreshWorker.refreshAll(appContext)
                                    WidgetKind.QUOTA -> QuotaRefreshWorker.refreshAll(appContext)
                                    WidgetKind.WALLOS -> WallosRefreshWorker.refreshAll(appContext)
                                }
                            }
                        }
                    } finally {
                        WidgetAlarmScheduler.align(appContext, kind, forceReschedule = true)
                        pendingResult.finish()
                    }
                }
            }
            Intent.ACTION_BOOT_COMPLETED -> {
                restoreWorkManager(appContext)
                WidgetAlarmScheduler.alignAll(appContext, forceReschedule = true)
            }
        }
    }

    private fun restoreWorkManager(context: Context) {
        val probeStore = WidgetConfigStore(context)
        for (id in WidgetAlarmScheduler.activeConfiguredIds(context, WidgetKind.PROBE)) {
            val config = probeStore.getConfig(id) ?: continue
            WidgetRefreshWorker.schedulePeriodic(context, id, config.refreshMinutes, replaceSchedule = true)
            if (probeStore.getSnapshot(id) == null && probeStore.getError(id) == null) {
                WidgetRefreshWorker.enqueueImmediate(context, id, initialOnly = true)
            }
        }

        for (id in WidgetAlarmScheduler.activeConfiguredIds(context, WidgetKind.QUOTA)) {
            val store = QuotaConfigStore(context, id)
            if (store.token != null) {
                QuotaRefreshWorker.schedule(context, id, store.interval, replaceSchedule = true)
                if (!QuotaWidgetProvider.displayed.containsKey(id)) {
                    QuotaRefreshWorker.enqueue(context, id, initialOnly = true)
                }
            }
        }

        for (id in WidgetAlarmScheduler.activeConfiguredIds(context, WidgetKind.WALLOS)) {
            if (WallosConfigStore(context, id).effectiveCredential != null) {
                WallosRefreshWorker.schedule(context, id, replaceSchedule = true)
                if (!WallosWidgetProvider.hasCached(id)) {
                    WallosRefreshWorker.enqueue(context, id, initialOnly = true)
                }
            }
        }
    }
}
