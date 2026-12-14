package com.mmwx.probe.widget.data

internal data class QuotaLayout(val shown: Int, val columns: Int, val diameter: Int) {
    companion object {
        fun calculate(width: Int, height: Int, accounts: Int): QuotaLayout {
            val count = accounts.coerceIn(0, 6)
            val rows = if (height >= 136 && count >= 3) 2 else 1
            val available = (width - 8).coerceAtLeast(1)
            val fit = (available / 24).coerceAtLeast(1)
            val columns = (if (rows == 2) (count + 1) / 2 else count).coerceIn(1, fit)
            val shown = minOf(count, columns * rows)
            val limit = minOf(available / columns - 8, (height - 4) / rows - 4)
            val diameter = listOf(62, 54, 46, 36, 28).firstOrNull { it <= limit } ?: 20
            return QuotaLayout(shown, columns, diameter)
        }
    }
}
