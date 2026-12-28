package org.ko6lvm.skinav.core.status

enum class OperatingStatus(val wire: String) {
    OPEN("open"),
    CLOSED("closed"),
    DELAYED("delayed"),
    ON_HOLD("on_hold"),
    SCHEDULED("scheduled"),
    UNKNOWN("unknown");

    val blocksRouting: Boolean get() = this == CLOSED || this == ON_HOLD

    companion object {
        fun fromWire(value: String?): OperatingStatus =
            entries.firstOrNull { it.wire == value?.lowercase() } ?: UNKNOWN
    }
}

enum class StatusFreshness {
    FRESH,
    STALE,
    NONE,
}

data class RemoteLiftStatus(
    val status: OperatingStatus,
    val reason: String? = null,
)

data class RemoteTrailStatus(
    val status: OperatingStatus,
    val groomed: Boolean = false,
    val reason: String? = null,
)

data class RemoteStatusSnapshot(
    val resortId: String,
    val source: String,
    val fetchedAtEpochMs: Long,
    val observedAtEpochMs: Long,
    val lifts: Map<String, RemoteLiftStatus>,
    val trails: Map<String, RemoteTrailStatus>,
)

data class ManualOverride(
    val isOpen: Boolean,
    val setAtEpochMs: Long,
)

data class MergedStatus(
    val freshness: StatusFreshness,
    val observedAtEpochMs: Long?,
    val lifts: Map<String, OperatingStatus>,
    val trails: Map<String, OperatingStatus>,
    val groomedTrails: Set<String>,
    val liftReasons: Map<String, String>,
    val trailReasons: Map<String, String> = emptyMap(),
    val closedLiftKeys: Set<String>,
    val closedTrailKeys: Set<String>,
    val activeManualLiftOverrides: Set<String>,
    val activeManualTrailOverrides: Set<String>,
) {
    fun isLiftOpen(statusKey: String): Boolean = statusKey !in closedLiftKeys
    fun isTrailOpen(statusKey: String): Boolean = statusKey !in closedTrailKeys
}
