package com.mmwx.probe.widget

import com.mmwx.probe.widget.data.QuotaLayout
import org.junit.Assert.assertEquals
import org.junit.Test

class QuotaLayoutTest {
    @Test fun wideShortStaysOnOneLine() {
        assertEquals(QuotaLayout(4, 4, 46), QuotaLayout.calculate(244, 60, 4))
        assertEquals(QuotaLayout(4, 4, 46), QuotaLayout.calculate(244, 115, 4))
        assertEquals(4, QuotaLayout.calculate(244, 135, 4).columns)
    }

    @Test fun tallAndSquareBalanceTheRings() {
        assertEquals(QuotaLayout(4, 2, 62), QuotaLayout.calculate(150, 136, 4))
        assertEquals(QuotaLayout(4, 2, 62), QuotaLayout.calculate(244, 140, 4))
        assertEquals(QuotaLayout(3, 2, 62), QuotaLayout.calculate(244, 140, 3))
        assertEquals(QuotaLayout(6, 3, 20), QuotaLayout.calculate(110, 136, 9))
    }

    @Test fun agyAccountsUseAvailableSpace() {
        assertEquals(QuotaLayout(5, 3, 36), QuotaLayout.calculate(150, 145, 5))
        assertEquals(QuotaLayout(6, 6, 28), QuotaLayout.calculate(244, 60, 6))
    }

    @Test fun narrowSingleLineFitsAndEmptyRemainsEmpty() {
        assertEquals(QuotaLayout(4, 4, 20), QuotaLayout.calculate(110, 44, 4))
        assertEquals(0, QuotaLayout.calculate(110, 44, 0).shown)
    }
}
