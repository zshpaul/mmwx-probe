package com.mmwx.probe.widget.worker

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.ExistingPeriodicWorkPolicy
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
        val manager = AppWidgetManager.getInstance(applicationContext)
        val requestedId = inputData.getInt(KEY_APP_WIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        val targetIds = if (requestedId != AppWidgetManager.INVALID_APPWIDGET_ID) {
            intArrayOf(requestedId)
        } else {
            manager.getAppWidgetIds(ComponentName(applicationContext, CfmonitorWidgetProvider::class.java))
        }

        var hadTransientFailure = false
        for (appWidgetId in targetIds) {
            val config = store.getConfig(appWidgetId) ?: continue
            when (val result = client.fetchSummary(config)) {
                is FetchResult.Success -> {
                    store.saveSnapshot(appWidgetId, result.rawJson)
                }
                is FetchResult.Failure -> {
                    store.saveError(appWidgetId, result.message)
                    if (result.httpStatus == null || result.httpStatus >= 500) {
                        hadTransientFailure = true
                    }
                }
            }
            CfmonitorWidgetProvider.updateAppWidget(applicationContext, manager, appWidgetId)
            manager.notifyAppWidgetViewDataChanged(appWidgetId, R.id.widget_node_list)
        }

        return if (hadTransientFailure && runAttemptCount < 2) Result.retry() else Result.success()
    }

    companion object {
        private const val KEY_APP_WIDGET_ID = "app_widget_id"
        private const val PERIODIC_WORK_PREFIX = "cfmonitor_periodic_"
        private const val IMMEDIATE_WORK_PREFIX = "cfmonitor_now_"

        fun schedulePeriodic(context: Context, appWidgetId: Int, refreshMinutes: Int) {
            val interval = refreshMinutes.coerceAtLeast(WidgetConfig.DEFAULT_REFRESH_MINUTES).toLong()
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()
            val input = Data.Builder()
                .putInt(KEY_APP_WIDGET_ID, appWidgetId)
                .build()
            val request = PeriodicWorkRequestBuilder<WidgetRefreshWorker>(interval, TimeUnit.MINUTES)
                .setConstraints(constraints)
                .setInputData(input)
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                "$PERIODIC_WORK_PREFIX$appWidgetId",
                ExistingPeriodicWorkPolicy.UPDATE,
                request,
            )
        }

        fun enqueueImmediate(context: Context, appWidgetId: Int) {
            val input = Data.Builder()
                .putInt(KEY_APP_WIDGET_ID, appWidgetId)
                .build()
            val request = OneTimeWorkRequestBuilder<WidgetRefreshWorker>()
                .setInputData(input)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(
                "$IMMEDIATE_WORK_PREFIX$appWidgetId",
                ExistingWorkPolicy.REPLACE,
                request,
            )
        }

        fun cancel(context: Context, appWidgetId: Int) {
            WorkManager.getInstance(context).cancelUniqueWork("$PERIODIC_WORK_PREFIX$appWidgetId")
            WorkManager.getInstance(context).cancelUniqueWork("$IMMEDIATE_WORK_PREFIX$appWidgetId")
        }
    }
}
