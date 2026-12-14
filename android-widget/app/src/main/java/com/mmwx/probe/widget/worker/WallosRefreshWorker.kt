package com.mmwx.probe.widget.worker

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.mmwx.probe.widget.data.WallosConfigStore
import com.mmwx.probe.widget.data.WallosApiClient
import com.mmwx.probe.widget.data.WallosFetchResult
import com.mmwx.probe.widget.widget.WallosWidgetProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.concurrent.TimeUnit

class WallosRefreshWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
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
        private const val INITIAL_ONLY = "initial_only"
        private const val FORCE = "force"
        private const val ID = "wallos_widget_id"

        suspend fun refreshAll(context: Context) {
            for (id in WidgetAlarmScheduler.activeConfiguredIds(context, WidgetKind.WALLOS)) {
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
            if (!WallosWidgetProvider.owns(context, id)) return
            val store = WallosConfigStore(context, id)
            val credential = store.effectiveCredential ?: return
            val hasDisplayCache = WallosWidgetProvider.hasCached(id)
            if (initialOnly && hasDisplayCache) return
            if (WidgetAlarmScheduler.shouldSkipDuplicateRefresh(
                    lastSuccessMs = RefreshSyncStore.getLastSuccessMs(context, WidgetKind.WALLOS, id),
                    nowMs = System.currentTimeMillis(),
                    hasDisplayCache = hasDisplayCache,
                    force = force,
                )
            ) {
                return
            }
            val result = WallosApiClient.fetch(credential)
            if (result is WallosFetchResult.Success) {
                withContext(Dispatchers.IO) {
                    com.mmwx.probe.widget.data.WallosLogos.load(result.renewals.take(6).mapNotNull { it.logo })
                }
                RefreshSyncStore.recordSuccess(context, WidgetKind.WALLOS, id)
            }
            withContext(Dispatchers.Main) {
                if (!isStopped() && store.effectiveCredential == credential) when (result) {
                    is WallosFetchResult.Success -> WallosWidgetProvider.render(context, id, result.renewals)
                    is WallosFetchResult.Failure -> WallosWidgetProvider.render(context, id, error = result.message)
                }
            }
        }

        fun enqueue(context: Context, id: Int, initialOnly: Boolean = false, force: Boolean = false) {
            val request = OneTimeWorkRequestBuilder<WallosRefreshWorker>()
                .setInputData(workDataOf(ID to id, INITIAL_ONLY to initialOnly, FORCE to force))
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(
                "wallos_now_$id",
                if (initialOnly) ExistingWorkPolicy.KEEP else ExistingWorkPolicy.REPLACE,
                request,
            )
        }

        fun schedule(context: Context, id: Int, replaceSchedule: Boolean = false) {
            val request = PeriodicWorkRequestBuilder<WallosRefreshWorker>(1, TimeUnit.HOURS)
                .setInitialDelay(1, TimeUnit.HOURS)
                .setInputData(workDataOf(ID to id))
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()).build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                "wallos_periodic_$id",
                periodicWidgetPolicy(replaceSchedule),
                request,
            )
        }

        fun cancel(context: Context, id: Int) {
            val manager = WorkManager.getInstance(context)
            manager.cancelUniqueWork("wallos_now_$id")
            manager.cancelUniqueWork("wallos_periodic_$id")
        }
    }
}
