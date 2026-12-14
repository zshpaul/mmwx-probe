package com.mmwx.probe.widget.worker

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.mmwx.probe.widget.R
import com.mmwx.probe.widget.data.FetchResult
import com.mmwx.probe.widget.data.WidgetApiClient
import com.mmwx.probe.widget.data.WidgetConfig
import com.mmwx.probe.widget.data.WidgetConfigStore
import com.mmwx.probe.widget.widget.CfmonitorWidgetProvider
import java.util.concurrent.TimeUnit

class WidgetRefreshWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    private val store = WidgetConfigStore(appContext)
    private val client = WidgetApiClient()

    override suspend fun doWork(): Result {
        val requestedId = inputData.getInt(KEY_APP_WIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        val initialOnly = inputData.getBoolean(INITIAL_ONLY, false)
        val force = inputData.getBoolean(KEY_FORCE, false)
        val targetIds = if (requestedId != AppWidgetManager.INVALID_APPWIDGET_ID) {
            intArrayOf(requestedId)
        } else {
            AppWidgetManager.getInstance(applicationContext)
                .getAppWidgetIds(ComponentName(applicationContext, CfmonitorWidgetProvider::class.java))
        }

        val hadTransientFailure = refreshIds(
            context = applicationContext,
            targetIds = targetIds,
            initialOnly = initialOnly,
            force = force,
            store = store,
            client = client,
            isStopped = { isStopped },
        )

        return if (hadTransientFailure && runAttemptCount < 2) Result.retry() else Result.success()
    }

    companion object {
        private const val KEY_APP_WIDGET_ID = "app_widget_id"
        private const val INITIAL_ONLY = "initial_only"
        private const val KEY_FORCE = "force"
        private const val PERIODIC_WORK_PREFIX = "cfmonitor_periodic_"
        private const val IMMEDIATE_WORK_PREFIX = "cfmonitor_now_"

        suspend fun refreshAll(context: Context) {
            val ids = WidgetAlarmScheduler.activeConfiguredIds(context, WidgetKind.PROBE).toIntArray()
            if (ids.isEmpty()) return
            refreshIds(
                context = context,
                targetIds = ids,
                initialOnly = false,
                force = false,
                store = WidgetConfigStore(context),
                client = WidgetApiClient(),
                isStopped = { false },
            )
        }

        private suspend fun refreshIds(
            context: Context,
            targetIds: IntArray,
            initialOnly: Boolean,
            force: Boolean,
            store: WidgetConfigStore,
            client: WidgetApiClient,
            isStopped: () -> Boolean,
        ): Boolean {
            val manager = AppWidgetManager.getInstance(context)
            var hadTransientFailure = false
            for (appWidgetId in targetIds) {
                val config = store.getConfig(appWidgetId) ?: continue
                val hasSnapshot = store.getSnapshot(appWidgetId) != null
                if (initialOnly && (hasSnapshot || store.getError(appWidgetId) != null)) continue
                if (WidgetAlarmScheduler.shouldSkipDuplicateRefresh(
                        lastSuccessMs = RefreshSyncStore.getLastSuccessMs(context, WidgetKind.PROBE, appWidgetId),
                        nowMs = System.currentTimeMillis(),
                        hasDisplayCache = hasSnapshot,
                        force = force,
                    )
                ) {
                    continue
                }
                val result = client.fetchSummary(config)
                if (isStopped() || store.getConfig(appWidgetId) != config) continue
                when (result) {
                    is FetchResult.Success -> {
                        store.saveSnapshot(appWidgetId, result.rawJson)
                        RefreshSyncStore.recordSuccess(context, WidgetKind.PROBE, appWidgetId)
                    }
                    is FetchResult.Failure -> {
                        store.saveError(appWidgetId, result.message)
                        if (result.httpStatus == null || result.httpStatus >= 500) {
                            hadTransientFailure = true
                        }
                    }
                }
                CfmonitorWidgetProvider.updateAppWidget(context, manager, appWidgetId)
                manager.notifyAppWidgetViewDataChanged(appWidgetId, R.id.widget_node_list)
            }
            return hadTransientFailure
        }

        fun schedulePeriodic(context: Context, appWidgetId: Int, refreshMinutes: Int, replaceSchedule: Boolean = false) {
            val interval = refreshMinutes.coerceAtLeast(WidgetConfig.DEFAULT_REFRESH_MINUTES).toLong()
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()
            val input = Data.Builder()
                .putInt(KEY_APP_WIDGET_ID, appWidgetId)
                .build()
            val request = PeriodicWorkRequestBuilder<WidgetRefreshWorker>(interval, TimeUnit.MINUTES)
                .setInitialDelay(interval, TimeUnit.MINUTES)
                .setConstraints(constraints)
                .setInputData(input)
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                "$PERIODIC_WORK_PREFIX$appWidgetId",
                periodicWidgetPolicy(replaceSchedule),
                request,
            )
        }

        fun enqueueImmediate(context: Context, appWidgetId: Int, initialOnly: Boolean = false, force: Boolean = false) {
            val input = Data.Builder()
                .putInt(KEY_APP_WIDGET_ID, appWidgetId)
                .putBoolean(INITIAL_ONLY, initialOnly)
                .putBoolean(KEY_FORCE, force)
                .build()
            val request = OneTimeWorkRequestBuilder<WidgetRefreshWorker>()
                .setInputData(input)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(
                "$IMMEDIATE_WORK_PREFIX$appWidgetId",
                if (initialOnly) ExistingWorkPolicy.KEEP else ExistingWorkPolicy.REPLACE,
                request,
            )
        }

        fun cancel(context: Context, appWidgetId: Int) {
            WorkManager.getInstance(context).cancelUniqueWork("$PERIODIC_WORK_PREFIX$appWidgetId")
            WorkManager.getInstance(context).cancelUniqueWork("$IMMEDIATE_WORK_PREFIX$appWidgetId")
        }
    }
}
