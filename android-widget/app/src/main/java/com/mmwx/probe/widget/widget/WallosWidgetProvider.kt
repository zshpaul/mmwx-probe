package com.mmwx.probe.widget.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import com.mmwx.probe.widget.data.WallosDisplay
import com.mmwx.probe.widget.data.WallosLogos
import java.time.LocalDate
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import com.mmwx.probe.widget.R
import com.mmwx.probe.widget.data.WallosConfigStore
import com.mmwx.probe.widget.data.WallosRenewal
import com.mmwx.probe.widget.data.upcomingWallosRenewals
import com.mmwx.probe.widget.ui.WallosConfigureActivity
import com.mmwx.probe.widget.worker.RefreshSyncStore
import com.mmwx.probe.widget.worker.WallosRefreshWorker
import com.mmwx.probe.widget.worker.WidgetAlarmScheduler
import com.mmwx.probe.widget.worker.WidgetKind

class WallosWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        refreshWidgets(context, ids)
    }

    private fun refreshWidgets(context: Context, ids: IntArray, replaceSchedule: Boolean = false) {
        for (id in ids) {
            if (!owns(context, id)) continue
            renderCached(context, id)
            if (WallosConfigStore(context, id).effectiveCredential != null) {
                WallosRefreshWorker.schedule(context, id, replaceSchedule)
                if (!hasCached(id)) WallosRefreshWorker.enqueue(context, id, initialOnly = true)
            }
        }
        WidgetAlarmScheduler.align(context, WidgetKind.WALLOS, forceReschedule = replaceSchedule)
    }

    override fun onReceive(context: Context, intent: Intent) {
        val manager = AppWidgetManager.getInstance(context)
        when (intent.action) {
            Intent.ACTION_CONFIGURATION_CHANGED -> manager.getAppWidgetIds(ComponentName(context, WallosWidgetProvider::class.java))
                .forEach { renderCached(context, it) }
            Intent.ACTION_MY_PACKAGE_REPLACED -> refreshWidgets(
                context,
                manager.getAppWidgetIds(ComponentName(context, WallosWidgetProvider::class.java)),
                replaceSchedule = true,
            )
            ACTION_REFRESH -> {
                val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
                if (owns(context, id) && WallosConfigStore(context, id).effectiveCredential != null) {
                    WallosRefreshWorker.enqueue(context, id, force = true)
                }
            }
            else -> super.onReceive(context, intent)
        }
    }

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
        renderCached(context, id)
    }

    override fun onDeleted(context: Context, ids: IntArray) {
        for (id in ids) {
            cached.remove(id)
            WallosConfigStore(context, id).clear()
            RefreshSyncStore.clearWidget(context, WidgetKind.WALLOS, id)
            WallosRefreshWorker.cancel(context, id)
        }
        WidgetAlarmScheduler.syncAfterDelete(context, WidgetKind.WALLOS, ids)
    }

    override fun onDisabled(context: Context) {
        WidgetAlarmScheduler.cancel(context, WidgetKind.WALLOS)
    }

    companion object {
        private const val ACTION_REFRESH = "com.mmwx.probe.widget.ACTION_WALLOS_REFRESH"
        const val HOME = "https://wallos.zsh-web.uk/"

        internal fun refreshDefaultInstances(context: Context) {
            val manager = AppWidgetManager.getInstance(context)
            for (id in manager.getAppWidgetIds(ComponentName(context, WallosWidgetProvider::class.java))) {
                val store = WallosConfigStore(context, id)
                if (store.credential != null) continue
                WallosRefreshWorker.cancel(context, id)
                RefreshSyncStore.clearWidget(context, WidgetKind.WALLOS, id)
                render(context, id)
                if (store.effectiveCredential != null) {
                    WallosRefreshWorker.schedule(context, id, replaceSchedule = true)
                    WallosRefreshWorker.enqueue(context, id, force = true)
                }
            }
            WidgetAlarmScheduler.align(context, WidgetKind.WALLOS, forceReschedule = true)
        }

        fun owns(context: Context, id: Int) = id > 0 &&
            AppWidgetManager.getInstance(context).getAppWidgetInfo(id)?.provider ==
            ComponentName(context, WallosWidgetProvider::class.java)

        private data class State(val icon: Int, val label: Int, val hint: String = "", val action: Int? = null, val intent: PendingIntent? = null)
        private data class Cached(val renewals: List<WallosRenewal>?, val error: String?, val updated: String?)
        private val cached = java.util.concurrent.ConcurrentHashMap<Int, Cached>()

        internal fun hasCached(id: Int) = cached.containsKey(id)

        private fun renderCached(context: Context, id: Int) {
            val result = cached[id]
            draw(context, id, result)
        }

        internal fun render(context: Context, id: Int, renewals: List<WallosRenewal>? = null, error: String? = null) {
            if (!owns(context, id)) return
            val updated = if (renewals != null) LocalTime.now().format(DateTimeFormatter.ofPattern("HH:mm")) else cached[id]?.updated
            val result = if (renewals == null && error == null) null else Cached(renewals, error, updated)
            if (result == null) cached.remove(id) else cached[id] = result
            draw(context, id, result)
        }

        private fun draw(context: Context, id: Int, result: Cached?) {
            if (!owns(context, id)) return
            val renewals = result?.renewals
            val error = result?.error
            val manager = AppWidgetManager.getInstance(context)
            val views = RemoteViews(context.packageName, R.layout.widget_wallos)
            val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            val settings = PendingIntent.getActivity(context, id, Intent(context, WallosConfigureActivity::class.java)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
                .putExtra(WallosConfigureActivity.EXTRA_EDIT_INSTANCE, true), flags)
            val refresh = PendingIntent.getBroadcast(context, id, Intent(context, WallosWidgetProvider::class.java)
                .setAction(ACTION_REFRESH).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id), flags)
            val home = PendingIntent.getActivity(context, id, Intent(Intent.ACTION_VIEW, Uri.parse(HOME)), flags)
            val configured = WallosConfigStore(context, id).effectiveCredential != null
            views.setOnClickPendingIntent(R.id.wallos_title, home)
            views.setOnClickPendingIntent(R.id.wallos_settings, settings)
            views.setOnClickPendingIntent(R.id.wallos_refresh, if (configured) refresh else settings)
            val options = manager.getAppWidgetOptions(id)
            val columns = WallosDisplay.columns(options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 180))
            val rows = WallosDisplay.rows(options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 134))
            val today = LocalDate.now()
            val upcoming = upcomingWallosRenewals(renewals.orEmpty(), columns * rows)
            val showRows = configured && upcoming.isNotEmpty()
            views.setViewVisibility(R.id.wallos_rows, if (showRows) View.VISIBLE else View.GONE)
            views.setViewVisibility(R.id.wallos_state, if (showRows) View.GONE else View.VISIBLE)
            views.setTextViewText(R.id.wallos_summary, if (renewals != null && configured) WallosDisplay.summary(renewals, today) else "")
            views.setTextViewText(R.id.wallos_updated, result?.updated ?: "--:--")
            val state = when {
                !configured -> State(R.drawable.ic_key, R.string.wallos_connect, context.getString(R.string.wallos_key_hint), R.string.wallos_state_settings, settings)
                error != null -> State(R.drawable.ic_cloud_off, R.string.wallos_state_error, error, R.string.wallos_retry, refresh)
                renewals == null -> State(R.drawable.ic_refresh, R.string.wallos_loading)
                else -> State(R.drawable.ic_check_circle, R.string.wallos_empty, context.getString(R.string.wallos_empty_hint))
            }
            views.setImageViewResource(R.id.wallos_state_icon, state.icon)
            views.setTextViewText(R.id.wallos_status, context.getString(state.label))
            views.setTextViewText(R.id.wallos_state_hint, state.hint)
            views.setViewVisibility(R.id.wallos_state_hint, if (state.hint.isEmpty()) View.GONE else View.VISIBLE)
            views.setViewVisibility(R.id.wallos_state_action, if (state.action == null) View.GONE else View.VISIBLE)
            state.action?.let { views.setTextViewText(R.id.wallos_state_action, context.getString(it)) }
            views.setOnClickPendingIntent(R.id.wallos_state_action, state.intent)
            views.setOnClickPendingIntent(R.id.wallos_status, if (configured) refresh else settings)
            views.removeAllViews(R.id.wallos_rows)
            if (showRows) for (items in upcoming.chunked(columns)) {
                val row = RemoteViews(context.packageName, R.layout.widget_wallos_grid_row)
                for (column in 0 until columns) {
                    val tile = RemoteViews(context.packageName, R.layout.widget_wallos_row)
                    val renewal = items.getOrNull(column)
                    if (renewal == null) tile.setViewVisibility(R.id.wallos_tile, View.INVISIBLE)
                    else {
                        val logo = WallosLogos.cached(renewal.logo)
                        tile.setViewVisibility(R.id.wallos_logo, if (logo == null) View.GONE else View.VISIBLE)
                        tile.setViewVisibility(R.id.wallos_initial, if (logo == null) View.VISIBLE else View.GONE)
                        if (logo != null) tile.setImageViewBitmap(R.id.wallos_logo, logo)
                        tile.setTextViewText(R.id.wallos_initial, renewal.name.trim().take(1).uppercase())
                        tile.setTextViewText(R.id.wallos_name, renewal.name)
                        tile.setTextViewText(R.id.wallos_date, WallosDisplay.tileDate(renewal.nextPayment))
                        tile.setTextViewText(R.id.wallos_amount, WallosDisplay.tileAmount(renewal.amount, renewal.currency))
                    }
                    row.addView(R.id.wallos_grid_row, tile)
                }
                views.addView(R.id.wallos_rows, row)
            }
            manager.updateAppWidget(id, views)
        }
    }
}
