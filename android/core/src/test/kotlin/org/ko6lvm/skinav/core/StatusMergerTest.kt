package org.ko6lvm.skinav.core

import org.ko6lvm.skinav.core.status.*
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.test.*

class StatusMergerTest {
    private val zone = ZoneId.of("America/Los_Angeles")
    private val dec25Noon = ZonedDateTime.of(2026, 12, 25, 12, 0, 0, 0, zone).toInstant().toEpochMilli()
    private val dec25Morning = ZonedDateTime.of(2026, 12, 25, 9, 0, 0, 0, zone).toInstant().toEpochMilli()
    private val dec26Morning = ZonedDateTime.of(2026, 12, 26, 8, 30, 0, 0, zone).toInstant().toEpochMilli()

    private val workerJson = """
        {
          "schemaVersion": 1,
          "resortId": "bear-valley",
          "source": "icecoast",
          "fetchedAt": "2026-12-25T19:00:00Z",
          "observedAt": "2026-12-25T19:00:00Z",
          "lifts": {
            "grizzly": { "status": "closed", "reason": "Low snow" },
            "mokelumne-express": { "status": "open" }
          },
          "trails": {
            "blue-jay-way": { "status": "open", "groomed": true },
            "red-baron": { "status": "closed", "groomed": false }
          }
        }
    """.trimIndent()

    @Test
    fun parsesWorkerJsonAndMergesFreshStatus() {
        val snap = StatusMerger.parseWorkerStatusJson(workerJson)
        val merged = StatusMerger.merge("America/Los_Angeles", snap, emptyMap(), emptyMap(), dec25Noon)
        assertEquals(StatusFreshness.FRESH, merged.freshness)
        assertFalse(merged.isLiftOpen("grizzly"))
        assertTrue(merged.isLiftOpen("mokelumne-express"))
        assertTrue(merged.isTrailOpen("blue-jay-way"))
        assertTrue("blue-jay-way" in merged.groomedTrails)
        assertFalse(merged.isTrailOpen("red-baron"))
        assertEquals("Low snow", merged.liftReasons["grizzly"])
    }

    @Test
    fun remoteClosuresExpireNextDayOrAfterTwelveHours() {
        val snap = StatusMerger.parseWorkerStatusJson(workerJson)
        val staleNextDay = StatusMerger.merge("America/Los_Angeles", snap, emptyMap(), emptyMap(), dec26Morning)
        assertEquals(StatusFreshness.STALE, staleNextDay.freshness)
        assertTrue(staleNextDay.isLiftOpen("grizzly"))
        assertTrue(staleNextDay.isTrailOpen("red-baron"))

        val plus13h = snap.observedAtEpochMs + 13L * 3600L * 1000L
        val staleByAge = StatusMerger.merge("America/Los_Angeles", snap, emptyMap(), emptyMap(), plus13h)
        assertEquals(StatusFreshness.STALE, staleByAge.freshness)
        assertTrue(staleByAge.closedLiftKeys.isEmpty())
    }

    @Test
    fun manualOverrideWinsSameDayAndResetsNextMorning() {
        val snap = StatusMerger.parseWorkerStatusJson(workerJson)
        val manualLifts = mapOf("grizzly" to ManualOverride(isOpen = true, setAtEpochMs = dec25Morning))
        val merged = StatusMerger.merge("America/Los_Angeles", snap, manualLifts, emptyMap(), dec25Noon)
        assertTrue(merged.isLiftOpen("grizzly"))
        assertTrue("grizzly" in merged.activeManualLiftOverrides)

        val nextDay = StatusMerger.merge("America/Los_Angeles", snap, manualLifts, emptyMap(), dec26Morning)
        assertTrue(nextDay.activeManualLiftOverrides.isEmpty())
    }
}
