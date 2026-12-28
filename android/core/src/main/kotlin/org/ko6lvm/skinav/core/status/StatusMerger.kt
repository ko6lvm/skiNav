package org.ko6lvm.skinav.core.status

import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId

object StatusMerger {
    private const val STALE_AFTER_MS = 12L * 60L * 60L * 1000L

    fun parseWorkerStatusJson(jsonStr: String): RemoteStatusSnapshot {
        val root = JSONObject(jsonStr)
        val resortId = root.getString("resortId")
        val source = root.optString("source", "icecoast")
        val fetchedMs = Instant.parse(root.getString("fetchedAt")).toEpochMilli()
        val observedMs = root.optString("observedAt", root.getString("fetchedAt"))
            .let { Instant.parse(it).toEpochMilli() }

        val lifts = LinkedHashMap<String, RemoteLiftStatus>()
        root.optJSONObject("lifts")?.let { obj ->
            val keys = obj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val item = obj.getJSONObject(k)
                lifts[k] = RemoteLiftStatus(
                    status = OperatingStatus.fromWire(item.optString("status")),
                    reason = item.optString("reason").takeIf { it.isNotEmpty() && it != "null" },
                )
            }
        }

        val trails = LinkedHashMap<String, RemoteTrailStatus>()
        root.optJSONObject("trails")?.let { obj ->
            val keys = obj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val item = obj.getJSONObject(k)
                trails[k] = RemoteTrailStatus(
                    status = OperatingStatus.fromWire(item.optString("status")),
                    groomed = item.optBoolean("groomed", false),
                    reason = item.optString("reason").takeIf { it.isNotEmpty() && it != "null" },
                )
            }
        }

        return RemoteStatusSnapshot(
            resortId = resortId,
            source = source,
            fetchedAtEpochMs = fetchedMs,
            observedAtEpochMs = observedMs,
            lifts = lifts,
            trails = trails,
        )
    }

    /**
     * Merge remote Worker snapshot + same-day manual overrides.
     * - Remote snapshots > 12h old or from an earlier local calendar day auto-expire to unverified open (STALE).
     * - Same-day manual toggles always override remote status and auto-reset the next local calendar day.
     */
    fun merge(
        timezone: String,
        remote: RemoteStatusSnapshot?,
        manualLifts: Map<String, ManualOverride>,
        manualTrails: Map<String, ManualOverride>,
        nowEpochMs: Long,
    ): MergedStatus {
        val zone = runCatching { ZoneId.of(timezone) }.getOrDefault(ZoneId.of("America/Los_Angeles"))
        val today = Instant.ofEpochMilli(nowEpochMs).atZone(zone).toLocalDate()

        val freshness = when {
            remote == null -> StatusFreshness.NONE
            nowEpochMs - remote.observedAtEpochMs > STALE_AFTER_MS -> StatusFreshness.STALE
            Instant.ofEpochMilli(remote.observedAtEpochMs).atZone(zone).toLocalDate().isBefore(today) -> StatusFreshness.STALE
            else -> StatusFreshness.FRESH
        }

        val lifts = LinkedHashMap<String, OperatingStatus>()
        val liftReasons = LinkedHashMap<String, String>()
        val trails = LinkedHashMap<String, OperatingStatus>()
        val trailReasons = LinkedHashMap<String, String>()
        val groomed = LinkedHashSet<String>()
        val closedLifts = LinkedHashSet<String>()
        val closedTrails = LinkedHashSet<String>()

        if (freshness == StatusFreshness.FRESH && remote != null) {
            for ((k, v) in remote.lifts) {
                lifts[k] = v.status
                if (v.reason != null) liftReasons[k] = v.reason
                if (v.status.blocksRouting) closedLifts.add(k)
            }
            for ((k, v) in remote.trails) {
                trails[k] = v.status
                if (v.reason != null) trailReasons[k] = v.reason
                if (v.groomed) groomed.add(k)
                if (v.status.blocksRouting) closedTrails.add(k)
            }
        }

        val activeManualLifts = LinkedHashSet<String>()
        for ((k, ov) in manualLifts) {
            val ovDate = Instant.ofEpochMilli(ov.setAtEpochMs).atZone(zone).toLocalDate()
            if (!ovDate.isBefore(today)) {
                activeManualLifts.add(k)
                liftReasons.remove(k)
                if (ov.isOpen) {
                    lifts[k] = OperatingStatus.OPEN
                    closedLifts.remove(k)
                } else {
                    lifts[k] = OperatingStatus.CLOSED
                    closedLifts.add(k)
                }
            }
        }

        val activeManualTrails = LinkedHashSet<String>()
        for ((k, ov) in manualTrails) {
            val ovDate = Instant.ofEpochMilli(ov.setAtEpochMs).atZone(zone).toLocalDate()
            if (!ovDate.isBefore(today)) {
                activeManualTrails.add(k)
                trailReasons.remove(k)
                if (ov.isOpen) {
                    trails[k] = OperatingStatus.OPEN
                    closedTrails.remove(k)
                } else {
                    trails[k] = OperatingStatus.CLOSED
                    closedTrails.add(k)
                }
            }
        }

        return MergedStatus(
            freshness = freshness,
            observedAtEpochMs = remote?.observedAtEpochMs,
            lifts = lifts,
            trails = trails,
            groomedTrails = groomed,
            liftReasons = liftReasons,
            trailReasons = trailReasons,
            closedLiftKeys = closedLifts,
            closedTrailKeys = closedTrails,
            activeManualLiftOverrides = activeManualLifts,
            activeManualTrailOverrides = activeManualTrails,
        )
    }
}
