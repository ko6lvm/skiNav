package org.ko6lvm.skinav.bridge

import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import org.ko6lvm.skinav.BuildConfig
import org.ko6lvm.skinav.core.feedback.IssueTag
import org.ko6lvm.skinav.core.feedback.MapIssueFlag
import org.ko6lvm.skinav.core.model.PoiCategory
import org.ko6lvm.skinav.core.model.ResortGraph
import org.ko6lvm.skinav.core.nav.NavClock
import org.ko6lvm.skinav.core.routing.NavStep
import org.ko6lvm.skinav.core.routing.RouteAlternativeSummary
import org.ko6lvm.skinav.core.routing.RouteGeometry
import org.ko6lvm.skinav.core.routing.RouteViaStop
import org.ko6lvm.skinav.core.routing.SkiRoute
import kotlin.math.roundToInt
import org.ko6lvm.skinav.data.MapThemeMode
import org.ko6lvm.skinav.state.AppController
import org.ko6lvm.skinav.state.SkiNavUiState
import org.ko6lvm.skinav.state.UndoKind

interface ShellCallbacks {
    fun onReady()
    fun onError(message: String)
    fun onContextLost()
    fun onRequestLocationPermission()
    fun onHaptic(kind: String)
    fun onSyncSystemBars(isDark: Boolean)
    fun onCanGoBackChanged(canGoBack: Boolean)
}

object SkiNavBridge {
    const val ASSET_HOST = "appassets.androidplatform.net"
    const val ASSET_ORIGIN = "https://$ASSET_HOST"
    private const val TAG = "SkiNavBridge"

    fun escapeForJsEval(json: String): String =
        json.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")

    fun resolveIsDark(mode: MapThemeMode, isSystemDark: Boolean): Boolean = when (mode) {
        MapThemeMode.AUTO -> isSystemDark
        MapThemeMode.DAY -> false
        MapThemeMode.DUSK -> true
    }

    private fun finite(value: Double): Double = value.takeIf { it.isFinite() } ?: 0.0

    private fun JSONObject.optNullableString(key: String): String? =
        if (has(key) && !isNull(key)) optString(key).takeIf { it.isNotBlank() } else null

    private fun JSONObject.optNullableBoolean(key: String): Boolean? =
        if (has(key) && !isNull(key)) optBoolean(key) else null

    fun buildCatalogJson(graph: ResortGraph): String {
        val items = JSONArray()

        for (t in graph.trails.values) {
            val topNode = graph.nodes[t.topNodeId]
            items.put(
                JSONObject()
                    .put("kind", "trail")
                    .put("id", t.id)
                    .put("name", t.name)
                    .put("routeNodeId", t.topNodeId)
                    .put("bottomNodeId", t.bottomNodeId)
                    .put("routeLabel", "Top of ${t.name}")
                    .put("lat", finite(topNode?.lat ?: 0.0))
                    .put("lon", finite(topNode?.lon ?: 0.0))
                    .put("difficulty", t.difficulty.wire)
                    .put("statusKey", t.statusKey)
                    .put("lengthM", finite(t.lengthM))
                    .put("isVillageSide", t.isVillageSide)
                    .put("isBowl", t.isBowl)
                    .put("isGlade", t.isGlade)
                    .put("isMogul", t.isMogul),
            )
        }

        for (l in graph.lifts.values) {
            val baseNode = graph.nodes[l.baseNodeId]
            items.put(
                JSONObject()
                    .put("kind", "lift")
                    .put("id", l.id)
                    .put("name", l.name)
                    .put("routeNodeId", l.baseNodeId)
                    .put("routeLabel", "${l.name} Base")
                    .put("lat", finite(baseNode?.lat ?: 0.0))
                    .put("lon", finite(baseNode?.lon ?: 0.0))
                    .put("statusKey", l.statusKey)
                    .put("liftType", l.type.label)
                    .put("verticalM", finite(l.verticalM))
                    .put("lengthM", finite(l.lengthM)),
            )
        }

        for (p in graph.terrainParks.values) {
            items.put(
                JSONObject()
                    .put("kind", "park")
                    .put("id", p.id)
                    .put("name", p.name)
                    .put("routeNodeId", p.accessNodeId)
                    .put("routeLabel", p.name)
                    .put("lat", finite(p.lat))
                    .put("lon", finite(p.lon))
                    .put("difficulty", p.difficulty.wire)
                    .put("description", p.description),
            )
        }

        for (p in graph.pois.values) {
            items.put(
                JSONObject()
                    .put("kind", "poi")
                    .put("id", p.id)
                    .put("name", p.name)
                    .put("routeNodeId", p.nodeId)
                    .put("routeLabel", p.name)
                    .put("lat", finite(p.lat))
                    .put("lon", finite(p.lon))
                    .put("category", p.category.wire)
                    .put("description", p.description),
            )
        }

        val startOptions = JSONArray()
        startOptions.put(
            JSONObject()
                .put("nodeId", JSONObject.NULL)
                .put("label", "Auto (GPS / Day Lodge)"),
        )
        val seenStartNodes = HashSet<String>()
        fun addStartOption(nodeId: String, label: String) {
            if (nodeId.isBlank() || !seenStartNodes.add(nodeId)) return
            startOptions.put(JSONObject().put("nodeId", nodeId).put("label", label))
        }

        val dayLodge = graph.pois["poi:day-lodge"]
            ?: graph.pois["day-lodge"]
            ?: graph.pois[graph.manifest.primaryLodgePoiId]
        dayLodge?.let { addStartOption(it.nodeId, it.name) }

        val summit = graph.pois.values.firstOrNull {
            it.category == PoiCategory.SUMMIT || it.name.contains("Mt. Reba", ignoreCase = true)
        }
        summit?.let { addStartOption(it.nodeId, it.name) }

        for (l in graph.lifts.values) {
            addStartOption(l.baseNodeId, "${l.name} Base")
            addStartOption(l.topNodeId, "${l.name} Top")
        }

        return JSONObject()
            .put("resortName", graph.manifest.name)
            .put("shortName", graph.manifest.shortName)
            .put("primaryLodgePoiId", graph.manifest.primaryLodgePoiId)
            .put("items", items)
            .put("startOptions", startOptions)
            .toString()
    }

    fun buildStateJson(
        state: SkiNavUiState,
        isSystemDark: Boolean,
        hasLocPerm: Boolean,
        hasFreshGps: Boolean,
        isDebug: Boolean,
    ): String {
        val graph = state.pack.graph
        val st = state.status
        val p = state.prefs
        val nowMs = System.currentTimeMillis()
        val isDark = resolveIsDark(state.mapThemeMode, isSystemDark)

        val gpsObj = state.lastGpsFix?.let { fix ->
            JSONObject()
                .put("lat", finite(fix.lat))
                .put("lon", finite(fix.lon))
                .put("bearingDeg", finite(fix.bearingDeg))
                .put("speedMps", finite(fix.speedMps))
                .put("eleM", finite(fix.eleM))
                .put("accuracyM", finite(fix.accuracyM.toDouble()))
        } ?: JSONObject.NULL

        val liftReasonsObj = JSONObject()
        for ((k, v) in st.liftReasons) {
            liftReasonsObj.put(k, v)
        }
        val trailReasonsObj = JSONObject()
        for ((k, v) in st.trailReasons) {
            trailReasonsObj.put(k, v)
        }
        val liftStatusesObj = JSONObject()
        for ((k, v) in st.lifts) {
            liftStatusesObj.put(k, v.wire)
        }
        val trailStatusesObj = JSONObject()
        for ((k, v) in st.trails) {
            trailStatusesObj.put(k, v.wire)
        }

        val statusObj = JSONObject()
            .put("freshness", st.freshness.name)
            .put("observedAtEpochMs", st.observedAtEpochMs ?: JSONObject.NULL)
            .put("openLifts", graph.lifts.values.count { st.isLiftOpen(it.statusKey) })
            .put("totalLifts", graph.lifts.size)
            .put("closedLiftKeys", JSONArray(st.closedLiftKeys.toList()))
            .put("closedTrailKeys", JSONArray(st.closedTrailKeys.toList()))
            .put("groomedTrailKeys", JSONArray(st.groomedTrails.toList()))
            .put("manualLiftKeys", JSONArray(st.activeManualLiftOverrides.toList()))
            .put("manualTrailKeys", JSONArray(st.activeManualTrailOverrides.toList()))
            .put("liftReasons", liftReasonsObj)
            .put("trailReasons", trailReasonsObj)
            .put("liftStatuses", liftStatusesObj)
            .put("trailStatuses", trailStatusesObj)
            .put("workerUrl", state.workerUrl)
            .put("isRefreshing", state.isRefreshingStatus)
            .put("statusMessage", state.statusMessage ?: JSONObject.NULL)

        val prefsObj = JSONObject()
            .put("maxDifficulty", p.maxDifficulty.wire)
            .put("avoidMoguls", p.avoidMoguls)
            .put("avoidGlades", p.avoidGlades)
            .put("avoidBowls", p.avoidBowls)
            .put("allowVillageSide", p.allowVillageSide)
            .put("priority", p.priority.name)
            .put("crowdLevel", p.crowdLevel.name)
            .put("riderMode", p.riderMode.name)

        val inspectedObj = state.inspectedFeature?.let { f ->
            val profileObj = f.profile?.let { prof ->
                JSONObject()
                    .put("stepM", finite(prof.stepM))
                    .put("startEleM", finite(prof.startEleM))
                    .put("dm", JSONArray(prof.dm))
            } ?: JSONObject.NULL
            JSONObject()
                .put("kind", f.kind)
                .put("id", f.id)
                .put("title", f.title)
                .put("subtitle", f.subtitle)
                .put("routeNodeId", f.routeNodeId)
                .put("routeLabel", f.routeLabel)
                .put("lat", finite(f.lat))
                .put("lon", finite(f.lon))
                .put("statusKey", f.statusKey ?: JSONObject.NULL)
                .put("isLift", f.isLift)
                .put("isOpen", f.isOpen)
                .put("operatingStatus", f.operatingStatus)
                .put("reason", f.reason ?: JSONObject.NULL)
                .put("bottomNodeId", f.bottomNodeId ?: JSONObject.NULL)
                .put("isGroomed", f.isGroomed)
                .put("difficulty", f.difficulty?.wire ?: JSONObject.NULL)
                .put("badgeLabel", f.badgeLabel ?: JSONObject.NULL)
                .put("exceedsDifficultyFilter", f.exceedsDifficultyFilter)
                .put("verticalM", f.verticalM?.let(::finite) ?: JSONObject.NULL)
                .put("lengthM", f.lengthM?.let(::finite) ?: JSONObject.NULL)
                .put("durationSec", f.durationSec?.let(::finite) ?: JSONObject.NULL)
                .put("avgGradeDeg", f.avgGradeDeg?.let(::finite) ?: JSONObject.NULL)
                .put("maxGradeDeg", f.maxGradeDeg?.let(::finite) ?: JSONObject.NULL)
                .put("flatM", f.flatM?.let(::finite) ?: JSONObject.NULL)
                .put("flatPct", f.flatPct ?: JSONObject.NULL)
                .put("isCatTrack", f.isCatTrack)
                .put("isNarrow", f.isNarrow)
                .put("note", f.note ?: JSONObject.NULL)
                .put("profile", profileObj)
        } ?: JSONObject.NULL

        val alts = state.previewAlternates
        val selIdx = state.selectedAltIdx.coerceIn(0, (alts.size - 1).coerceAtLeast(0))
        val unionPoints = if (alts.size > 1) alts.flatMap { it.route.polyline } else null
        val previewObj = state.previewRoute?.let { route ->
            buildRouteJson(graph, route, nowMs, unionPoints)
        } ?: JSONObject.NULL

        val selectedDur = state.previewRoute?.totalDurationSec ?: 0.0
        val altsArr = JSONArray()
        for ((idx, alt) in alts.withIndex()) {
            val r = alt.route
            val deltaSec = (r.totalDurationSec - selectedDur).roundToInt()
            altsArr.put(
                JSONObject()
                    .put("idx", idx)
                    .put("id", alt.id)
                    .put("badges", JSONArray(alt.badges))
                    .put("via", alt.via)
                    .put("totalDurationSec", finite(r.totalDurationSec))
                    .put("totalDistanceM", finite(r.totalDistanceM))
                    .put("liftCount", r.liftCount)
                    .put("maxDifficulty", r.maxDifficulty?.wire ?: JSONObject.NULL)
                    .put("steepestDeg", finite(r.terrainStats?.steepestDeg ?: 0.0))
                    .put("steepestName", r.terrainStats?.steepestName ?: JSONObject.NULL)
                    .put("flatM", finite(r.terrainStats?.flatM ?: 0.0))
                    .put("flatPct", r.terrainStats?.flatPct ?: 0)
                    .put("deltaSec", deltaSec),
            )
        }
        val altGeoJson = buildAltRouteGeoJson(graph, alts, selIdx, selectedDur)

        val activeNavObj = state.activeNav?.let { nav ->
            val clock = NavClock.computeClosingInfo(graph.manifest, nav.remainingDurationSec, nowMs)
            JSONObject()
                .put("motionState", nav.motionState.name)
                .put("distanceToNextStepM", finite(nav.distanceToNextStepM))
                .put("remainingDistanceM", finite(nav.remainingDistanceM))
                .put("alongRouteM", finite(nav.alongRouteM))
                .put("viaPassed", nav.viaPassed)
                .put("remainingDurationSec", finite(nav.remainingDurationSec))
                .put("arrivalLocal", clock.arrivalLocal)
                .put("closeTimeLocal", clock.closeTimeLocal)
                .put("activeLiftId", nav.activeLiftId ?: JSONObject.NULL)
                .put("liftEtaSec", nav.liftEtaSec?.let(::finite) ?: JSONObject.NULL)
                .put("currentStep", buildStepJson(nav.currentStep))
                .put("nextStep", nav.nextStep?.let(::buildStepJson) ?: JSONObject.NULL)
                .put("route", buildRouteJson(graph, nav.route, nowMs))
        } ?: JSONObject.NULL

        val recentsArr = JSONArray()
        for ((kind, id) in state.recentDestinations) {
            recentsArr.put(JSONObject().put("kind", kind).put("id", id))
        }

        val runsArr = JSONArray()
        for (r in state.runs) {
            runsArr.put(
                JSONObject()
                    .put("id", r.id)
                    .put("startLabel", r.startLabel)
                    .put("destinationLabel", r.destinationLabel)
                    .put("viaSummary", r.viaSummary)
                    .put("startedAtMs", r.startedAtMs)
                    .put("endedAtMs", r.endedAtMs)
                    .put("completed", r.completed)
                    .put("rerouteCount", r.rerouteCount),
            )
        }

        val flagsArr = JSONArray()
        for (f in state.issueFlags) {
            flagsArr.put(
                JSONObject()
                    .put("id", f.id)
                    .put("tag", f.tag.wire)
                    .put("tagLabel", f.tag.label)
                    .put("note", f.note)
                    .put("nearestName", f.nearestName ?: JSONObject.NULL)
                    .put("lat", finite(f.lat))
                    .put("lon", finite(f.lon))
                    .put("createdAtEpochMs", f.createdAtEpochMs),
            )
        }

        val undoObj = state.undoAction?.let { u ->
            val kindWire = when (u.kind) {
                UndoKind.STOP_NAV -> "stop_nav"
                UndoKind.MARK_CLOSED -> "mark_closed"
            }
            JSONObject()
                .put("kind", kindWire)
                .put("label", u.label)
                .put("cta", u.cta)
                .put("expiresAtMs", u.expiresAtMs)
        } ?: JSONObject.NULL

        val toastObj = state.snackbarMessage?.let { msg ->
            JSONObject().put("message", msg)
        } ?: JSONObject.NULL

        val customStartLabel = state.customStartNodeId?.let { graph.nodeLabel(it) }
            ?: state.previewTarget?.overrideStartId?.let { graph.nodeLabel(it) }
            ?: if (hasFreshGps) "Current location" else "Auto (Day Lodge)"
        val previewTargetObj = state.previewTarget?.let { tgt ->
            val viaObj = tgt.viaStop?.let { v ->
                JSONObject()
                    .put("nodeId", v.nodeId)
                    .put("label", v.label)
                    .put("trailId", v.trailId ?: JSONObject.NULL)
            } ?: JSONObject.NULL
            JSONObject()
                .put("destNodeId", tgt.destNodeId)
                .put("destLabel", tgt.destLabel)
                .put("viaStop", viaObj)
        } ?: JSONObject.NULL
        val arrivalObj = state.arrivalInfo?.let { arr ->
            JSONObject()
                .put("destinationNodeId", arr.destinationNodeId)
                .put("destinationLabel", arr.destinationLabel)
                .put("lat", finite(arr.lat))
                .put("lon", finite(arr.lon))
        } ?: JSONObject.NULL

        return JSONObject()
            .put("theme", if (isDark) "dark" else "light")
            .put("mapThemeMode", state.mapThemeMode.name)
            .put("is3dView", state.is3dView)
            .put("compassMode", state.compassMode.name)
            .put("voiceEnabled", state.voiceEnabled)
            .put("isDebug", isDebug)
            .put("hasLocationPermission", hasLocPerm)
            .put("hasFreshInResortGps", hasFreshGps)
            .put("gpsFix", gpsObj)
            .put("status", statusObj)
            .put("prefs", prefsObj)
            .put("customStartNodeId", state.customStartNodeId ?: JSONObject.NULL)
            .put("customStartLabel", customStartLabel)
            .put("inspectedFeature", inspectedObj)
            .put("previewTarget", previewTargetObj)
            .put("previewError", state.previewError ?: JSONObject.NULL)
            .put("previewRoute", previewObj)
            .put("previewAlternates", altsArr)
            .put("selectedAltIdx", selIdx)
            .put("altRouteGeoJson", altGeoJson)
            .put("activeNav", activeNavObj)
            .put("arrivalInfo", arrivalObj)
            .put("recents", recentsArr)
            .put("runs", runsArr)
            .put("issueFlags", flagsArr)
            .put("flagsGeoJson", buildFlagsGeoJson(state.issueFlags))
            .put("undoAction", undoObj)
            .put("toast", toastObj)
            .toString()
    }

    private fun buildRouteJson(
        graph: ResortGraph,
        route: SkiRoute,
        nowMs: Long,
        boundsOverridePoints: List<org.ko6lvm.skinav.core.model.LatLon>? = null,
    ): JSONObject {
        val clock = NavClock.computeClosingInfo(graph.manifest, route.totalDurationSec, nowMs)
        val boundsObj = RouteGeometry.computePaddedBounds(boundsOverridePoints ?: route.polyline)?.let { gb ->
            JSONObject()
                .put("south", finite(gb.south))
                .put("west", finite(gb.west))
                .put("north", finite(gb.north))
                .put("east", finite(gb.east))
        } ?: JSONObject.NULL

        val stepsArr = JSONArray()
        for (s in route.steps) {
            stepsArr.put(buildStepJson(s))
        }

        val cwObj = JSONObject()
            .put("level", route.closingWarning.level.name)
            .put("message", route.closingWarning.message)

        val statsObj = route.terrainStats?.let { ts ->
            JSONObject()
                .put("verticalDropM", finite(ts.verticalDropM))
                .put("skiDistanceM", finite(ts.skiDistanceM))
                .put("avgGradeDeg", finite(ts.avgGradeDeg))
                .put("steepestDeg", finite(ts.steepestDeg))
                .put("steepestName", ts.steepestName ?: JSONObject.NULL)
                .put("steepestEdgeId", ts.steepestEdgeId ?: JSONObject.NULL)
                .put("flatM", finite(ts.flatM))
                .put("flatPct", ts.flatPct)
        } ?: JSONObject.NULL

        val legsArr = JSONArray()
        for (leg in route.profileLegs) {
            legsArr.put(
                JSONObject()
                    .put("kind", leg.kind)
                    .put("name", leg.name)
                    .put("stepIndex", leg.stepIndex)
                    .put("startEleM", finite(leg.startEleM))
                    .put("endEleM", finite(leg.endEleM))
                    .put("distanceM", finite(leg.distanceM))
                    .put("durationSec", finite(leg.durationSec))
                    .put("stepM", finite(leg.stepM))
                    .put("elevationsM", JSONArray(leg.elevationsM.map(::finite)))
                    .put("gradesDeg", JSONArray(leg.gradesDeg.map(::finite)))
                    .put("sampleDistM", JSONArray(leg.sampleDistM.map(::finite))),
            )
        }

        val viaObj = route.viaStop?.let { v ->
            JSONObject()
                .put("nodeId", v.nodeId)
                .put("label", v.label)
                .put("trailId", v.trailId ?: JSONObject.NULL)
        } ?: JSONObject.NULL

        return JSONObject()
            .put("routeId", route.routeId)
            .put("startNodeId", route.startNodeId)
            .put("destinationNodeId", route.destinationNodeId)
            .put("startLabel", route.startLabel)
            .put("destinationLabel", route.destinationLabel)
            .put("totalDistanceM", finite(route.totalDistanceM))
            .put("totalDurationSec", finite(route.totalDurationSec))
            .put("liftCount", route.liftCount)
            .put("maxDifficulty", route.maxDifficulty?.wire ?: JSONObject.NULL)
            .put("usesVillageSide", route.usesVillageSide)
            .put("arrivalLocal", clock.arrivalLocal)
            .put("closeTimeLocal", clock.closeTimeLocal)
            .put("closingWarning", cwObj)
            .put("terrainStats", statsObj)
            .put("profileLegs", legsArr)
            .put("viaStop", viaObj)
            .put("bounds", boundsObj)
            .put("routeGeoJson", buildRouteGeoJson(graph, route))
            .put("steps", stepsArr)
    }

    private fun buildAltRouteGeoJson(
        graph: ResortGraph,
        alts: List<RouteAlternativeSummary>,
        selectedIdx: Int,
        selectedDurSec: Double,
    ): JSONObject {
        val features = JSONArray()
        val selectedPoly = alts.getOrNull(selectedIdx)?.route?.polyline.orEmpty()
        for ((idx, alt) in alts.withIndex()) {
            if (idx == selectedIdx) continue
            for (seg in RouteGeometry.splitSegments(graph, alt.route)) {
                if (seg.coords.size < 2) continue
                val coords = JSONArray()
                for (pt in seg.coords) {
                    coords.put(JSONArray().put(finite(pt.lon)).put(finite(pt.lat)))
                }
                features.put(
                    JSONObject()
                        .put("type", "Feature")
                        .put(
                            "properties",
                            JSONObject()
                                .put("kind", "line")
                                .put("isLift", seg.isLift)
                                .put("altIdx", idx),
                        )
                        .put(
                            "geometry",
                            JSONObject().put("type", "LineString").put("coordinates", coords),
                        ),
                )
            }
            val anchor = RouteGeometry.buildAltLabelAnchor(selectedPoly, alt.route.polyline)
            if (anchor != null) {
                val deltaMin = ((alt.route.totalDurationSec - selectedDurSec) / 60.0).roundToInt()
                val deltaLabel = when {
                    deltaMin > 0 -> "+$deltaMin min"
                    deltaMin < 0 -> "$deltaMin min"
                    else -> "Same time"
                }
                val viaShort = alt.via.takeIf { it.isNotBlank() }?.let { " · via $it" } ?: ""
                features.put(
                    JSONObject()
                        .put("type", "Feature")
                        .put(
                            "properties",
                            JSONObject()
                                .put("kind", "label")
                                .put("altIdx", idx)
                                .put("label", "$deltaLabel$viaShort"),
                        )
                        .put(
                            "geometry",
                            JSONObject()
                                .put("type", "Point")
                                .put("coordinates", JSONArray().put(finite(anchor.lon)).put(finite(anchor.lat))),
                        ),
                )
            }
        }
        return JSONObject().put("type", "FeatureCollection").put("features", features)
    }

    private fun buildStepJson(step: NavStep): JSONObject =
        JSONObject()
            .put("stepIndex", step.stepIndex)
            .put("action", step.action.name)
            .put("title", step.title)
            .put("subtitle", step.subtitle)
            .put("distanceM", finite(step.distanceM))
            .put("durationSec", finite(step.durationSec))
            .put("difficulty", step.difficulty?.wire ?: JSONObject.NULL)
            .put("liftId", step.liftId ?: JSONObject.NULL)
            .put("lat", finite(step.maneuverPoint.lat))
            .put("lon", finite(step.maneuverPoint.lon))

    private fun buildRouteGeoJson(graph: ResortGraph, route: SkiRoute): JSONObject {
        val features = JSONArray()
        for (seg in RouteGeometry.splitSegments(graph, route)) {
            if (seg.coords.size < 2) continue
            val coords = JSONArray()
            for (pt in seg.coords) {
                coords.put(JSONArray().put(finite(pt.lon)).put(finite(pt.lat)))
            }
            features.put(
                JSONObject()
                    .put("type", "Feature")
                    .put(
                        "properties",
                        JSONObject()
                            .put("isLift", seg.isLift)
                            .put("name", seg.name),
                    )
                    .put(
                        "geometry",
                        JSONObject().put("type", "LineString").put("coordinates", coords),
                    ),
            )
        }
        if (route.polyline.size >= 2) {
            val start = route.polyline.first()
            val end = route.polyline.last()
            features.put(
                JSONObject()
                    .put("type", "Feature")
                    .put("properties", JSONObject().put("kind", "endpoint").put("role", "start"))
                    .put(
                        "geometry",
                        JSONObject()
                            .put("type", "Point")
                            .put("coordinates", JSONArray().put(finite(start.lon)).put(finite(start.lat))),
                    ),
            )
            features.put(
                JSONObject()
                    .put("type", "Feature")
                    .put("properties", JSONObject().put("kind", "endpoint").put("role", "end"))
                    .put(
                        "geometry",
                        JSONObject()
                            .put("type", "Point")
                            .put("coordinates", JSONArray().put(finite(end.lon)).put(finite(end.lat))),
                    ),
            )
        }
        return JSONObject().put("type", "FeatureCollection").put("features", features)
    }

    private fun buildFlagsGeoJson(flags: List<MapIssueFlag>): JSONObject {
        val features = JSONArray()
        for (f in flags) {
            features.put(
                JSONObject()
                    .put("type", "Feature")
                    .put("properties", JSONObject().put("tag", f.tag.wire))
                    .put(
                        "geometry",
                        JSONObject()
                            .put("type", "Point")
                            .put("coordinates", JSONArray().put(finite(f.lon)).put(finite(f.lat))),
                    ),
            )
        }
        return JSONObject().put("type", "FeatureCollection").put("features", features)
    }

    fun handleMessage(
        rawJson: String,
        controller: AppController,
        callbacks: ShellCallbacks,
    ) {
        val obj = runCatching { JSONObject(rawJson) }.getOrElse {
            Log.w(TAG, "Malformed bridge JSON", it)
            return
        }
        when (obj.optString("type")) {
            "ready" -> callbacks.onReady()
            "error" -> {
                val msg = obj.optString("message", "Map error")
                Log.e(TAG, "JS error: $msg")
                callbacks.onError(msg)
            }
            "contextLost" -> callbacks.onContextLost()
            "featureTap" -> {
                val kind = obj.optString("kind").trim()
                val id = obj.optString("id").trim()
                if (kind.isNotEmpty() && id.isNotEmpty()) {
                    controller.inspectFeature(kind, id)
                }
            }
            "mapBlankTap" -> controller.dismissInspect()
            "selectCatalogItem" -> {
                val kind = obj.optString("kind").trim()
                val id = obj.optString("id").trim()
                if (kind.isNotEmpty() && id.isNotEmpty()) {
                    controller.selectCatalogItem(kind, id)
                }
            }
            "dismissInspect" -> controller.dismissInspect()
            "previewRoute" -> {
                val destNodeId = obj.optNullableString("destNodeId")
                    ?: obj.optNullableString("destinationNodeId")
                    ?: return
                val destLabel = obj.optNullableString("destLabel")
                    ?: obj.optNullableString("destinationLabel")
                val overrideStartId = obj.optNullableString("overrideStartId")
                val viaObj = obj.optJSONObject("viaStop")
                val via = viaObj?.optNullableString("nodeId")?.let { nid ->
                    RouteViaStop(
                        nodeId = nid,
                        label = viaObj.optString("label", controller.pack.graph.nodeLabel(nid)),
                        trailId = viaObj.optNullableString("trailId"),
                    )
                }
                controller.previewRouteTo(
                    destNodeId,
                    destLabel,
                    preserveSelection = true,
                    viaStop = via,
                    overrideStartId = overrideStartId,
                )
            }
            "skiFullRun" -> {
                val trailId = obj.optNullableString("trailId") ?: return
                controller.skiFullRun(trailId)
            }
            "setViaStop" -> {
                val viaObj = obj.optJSONObject("viaStop") ?: return
                val nid = viaObj.optNullableString("nodeId") ?: return
                val via = RouteViaStop(
                    nodeId = nid,
                    label = viaObj.optString("label", controller.pack.graph.nodeLabel(nid)),
                    trailId = viaObj.optNullableString("trailId"),
                )
                controller.setViaStop(via)
            }
            "clearViaStop" -> controller.clearViaStop()
            "dismissArrival" -> controller.dismissArrival()
            "locate" -> {
                if (!controller.requestSingleLocationFix()) {
                    callbacks.onRequestLocationPermission()
                }
            }
            "previewBackToLodge" -> controller.previewBackToLodge()
            "setCustomStart" -> controller.setCustomStart(obj.optNullableString("nodeId"))
            "dismissPreview" -> controller.dismissPreview()
            "selectAlternate" -> controller.selectAlternate(obj.optInt("idx", 0))
            "startNavigation" -> {
                val requestedSim = obj.optBoolean("simulate", false)
                if (requestedSim && !BuildConfig.DEBUG) return
                val simulate = requestedSim && BuildConfig.DEBUG
                val destNodeId = obj.optNullableString("destNodeId")
                    ?: obj.optNullableString("destinationNodeId")
                val destLabel = obj.optNullableString("destLabel")
                    ?: obj.optNullableString("destinationLabel")
                val started = if (destNodeId != null) {
                    val label = destLabel ?: controller.pack.graph.nodeLabel(destNodeId)
                    controller.startNavigationTo(destNodeId, label, simulate = simulate)
                } else {
                    val preview = controller.state.value.previewRoute ?: return
                    controller.startNavigation(preview, simulate = simulate)
                }
                if (!started && !simulate && !controller.hasLocationPermission()) {
                    callbacks.onRequestLocationPermission()
                }
            }
            "stopNavigation" -> controller.stopNavigation()
            "undoStopNavigation" -> controller.undoStopNavigation()
            "forceReroute" -> controller.forceReroute()
            "markCurrentSegmentClosed" -> controller.markCurrentSegmentClosedAndReroute()
            "undoLastClosure" -> controller.undoLastClosure()
            "toggleInspectedClosed" -> controller.toggleInspectedClosed()
            "updatePreferences" -> {
                val patch = obj.optJSONObject("patch") ?: obj
                controller.updatePreferencesFromPatch(
                    maxDifficultyWire = patch.optNullableString("maxDifficulty"),
                    avoidMoguls = patch.optNullableBoolean("avoidMoguls"),
                    avoidGlades = patch.optNullableBoolean("avoidGlades"),
                    avoidBowls = patch.optNullableBoolean("avoidBowls"),
                    allowVillageSide = patch.optNullableBoolean("allowVillageSide"),
                    priorityName = patch.optNullableString("priority"),
                    crowdLevelName = patch.optNullableString("crowdLevel"),
                    riderModeName = patch.optNullableString("riderMode"),
                )
            }
            "toggleLiftManual" -> {
                val key = obj.optNullableString("statusKey")
                    ?: obj.optNullableString("key")
                    ?: return
                val isOpen = obj.optNullableBoolean("isOpen")
                    ?: !controller.state.value.status.isLiftOpen(key)
                controller.toggleLiftManual(key, isOpen)
            }
            "toggleTrailManual" -> {
                val key = obj.optNullableString("statusKey")
                    ?: obj.optNullableString("key")
                    ?: return
                val isOpen = obj.optNullableBoolean("isOpen")
                    ?: !controller.state.value.status.isTrailOpen(key)
                controller.toggleTrailManual(key, isOpen)
            }
            "clearManualOverrides" -> controller.clearManualOverrides()
            "toggle3d" -> controller.toggle3dView()
            "cycleCompassMode" -> controller.cycleCompassMode()
            "setMapThemeMode" -> {
                val modeName = obj.optNullableString("mode") ?: return
                val mode = MapThemeMode.entries.firstOrNull { it.name.equals(modeName, ignoreCase = true) }
                    ?: return
                controller.setMapThemeMode(mode)
            }
            "toggleVoice" -> controller.toggleVoice()
            "refreshStatus" -> controller.refreshRemoteStatus(silent = false)
            "saveWorkerUrl" -> controller.saveWorkerUrl(obj.optString("url", ""))
            "addIssueFlag" -> {
                val tag = IssueTag.fromWire(obj.optString("tag", "other"))
                val note = obj.optString("note", "")
                controller.addIssueFlag(tag, note)
            }
            "exportIssueFlags" -> controller.exportIssueFlags()
            "requestLocationPermission" -> callbacks.onRequestLocationPermission()
            "haptic" -> callbacks.onHaptic(obj.optString("kind", "tick"))
            "syncSystemBars" -> {
                val isDark = obj.optNullableBoolean("isDark")
                    ?: (obj.optString("theme") == "dark")
                callbacks.onSyncSystemBars(isDark)
            }
            "setCanGoBack" -> callbacks.onCanGoBackChanged(obj.optBoolean("canGoBack", false))
            "consumeToast" -> controller.consumeSnackbar()
            "consumeUndo" -> controller.consumeUndo()
            else -> Unit
        }
    }
}
