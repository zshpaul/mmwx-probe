package com.mmwx.probe.widget.worker

import androidx.work.ExistingPeriodicWorkPolicy

internal fun periodicWidgetPolicy(replaceSchedule: Boolean): ExistingPeriodicWorkPolicy =
    if (replaceSchedule) ExistingPeriodicWorkPolicy.CANCEL_AND_REENQUEUE else ExistingPeriodicWorkPolicy.KEEP
