package com.mmwx.probe.widget.worker

import android.content.Context
import androidx.work.*
import com.mmwx.probe.widget.data.QuotaApiClient
import com.mmwx.probe.widget.data.QuotaConfigStore
import com.mmwx.probe.widget.data.QuotaFetchResult
import com.mmwx.probe.widget.widget.QuotaWidgetProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.concurrent.TimeUnit

class QuotaRefreshWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val id = inputData.getInt(ID, -1)
        refreshInstance(
            context = applicationContext,
            id = id,
            initialOnly = inputData.getBoolean(INITIAL_ONLY, false),
            force = inputData.getBoolean(FORCE, false),
            isStopped = { isStopped },
        )
        return Result.success()
    }

    companion object {
        private const val ID = "quota_widget_id"
        private const val INITIAL_ONLY = "initial_only"
        private const val FORCE = "manual"

        suspend fun refreshAll(context: Context) {
            for (id in WidgetAlarmScheduler.activeConfiguredIds(context, WidgetKind.QUOTA)) {
                refreshInstance(
                    context = context,
                    id = id,
                    initialOnly = false,
                    force = false,
                    isStopped = { false },
                )
            }
        }

        private suspend fun refreshInstance(
            context: Context,
            id: Int,
            initialOnly: Boolean,
            force: Boolean,
            isStopped: () -> Boolean,
        ) {
            if (!QuotaWidgetProvider.owns(context, id)) return
            val store = QuotaConfigStore(context, id)
            val token = store.token ?: return
            val hasDisplayCache = QuotaWidgetProvider.displayed.containsKey(id)
            if (initialOnly && hasDisplayCache) return
            if (WidgetAlarmScheduler.shouldSkipDuplicateRefresh(
                    lastSuccessMs = RefreshSyncStore.getLastSuccessMs(context, WidgetKind.QUOTA, id),
                    nowMs = System.currentTimeMillis(),
                    hasDisplayCache = hasDisplayCache,
                    force = force,
                )
            ) {
                return
            }
            val result = QuotaApiClient().fetch(token, force)
            withContext(Dispatchers.Main) {
                if (!isStopped() && store.token == token && QuotaWidgetProvider.owns(context, id)) {
                    when (result) {
                        is QuotaFetchResult.Success -> {
                            RefreshSyncStore.recordSuccess(context, WidgetKind.QUOTA, id)
                        }
                        is QuotaFetchResult.Failure -> if (result.expired) {
                            store.delete()
                            RefreshSyncStore.clearWidget(context, WidgetKind.QUOTA, id)
                            WorkManager.getInstance(context).cancelUniqueWork("quota_periodic_$id")
                            WidgetAlarmScheduler.syncAfterDelete(context, WidgetKind.QUOTA)
                        }
                    }
                    QuotaWidgetProvider.render(context, id, result)
                }
            }
        }

        fun schedule(context: Context, id: Int, minutes: Int, replaceSchedule: Boolean = false) {
            val interval = minutes.coerceAtLeast(15).toLong()
            val request = PeriodicWorkRequestBuilder<QuotaRefreshWorker>(interval, TimeUnit.MINUTES)
                .setInitialDelay(interval, TimeUnit.MINUTES)
                .setInputData(workDataOf(ID to id))
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork("quota_periodic_$id", periodicWidgetPolicy(replaceSchedule), request)
        }

        fun enqueue(context: Context, id: Int, force: Boolean = false, initialOnly: Boolean = false) {
            val request = OneTimeWorkRequestBuilder<QuotaRefreshWorker>()
                .setInputData(workDataOf(ID to id, FORCE to force, INITIAL_ONLY to initialOnly)).build()
            WorkManager.getInstance(context).enqueueUniqueWork("quota_now_$id",
                if (force) ExistingWorkPolicy.REPLACE else ExistingWorkPolicy.KEEP, request)
        }

        fun cancel(context: Context, id: Int) {
            WorkManager.getInstance(context).cancelUniqueWork("quota_periodic_$id")
            WorkManager.getInstance(context).cancelUniqueWork("quota_now_$id")
        }
    }
}
