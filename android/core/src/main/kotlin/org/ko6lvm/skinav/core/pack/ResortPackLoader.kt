package org.ko6lvm.skinav.core.pack

import org.json.JSONArray
import org.json.JSONObject
import org.ko6lvm.skinav.core.model.*

object ResortPackLoader {
    fun load(manifestJson: String, graphJson: String): ResortGraph {
        val m = JSONObject(manifestJson)
        val hoursObj = m.getJSONObject("defaultHours")
        val bboxObj = m.getJSONObject("bbox")
        val manifest = ResortManifest(
            schemaVersion = m.getInt("schemaVersion"),
            packVersion = m.getString("packVersion"),
            resortId = m.getString("resortId"),
            name = m.getString("name"),
            shortName = m.optString("shortName", m.getString("name")),
            timezone = m.optString("timezone", "America/Los_Angeles"),
            icecoastSlug = m.optString("icecoastSlug", ""),
            isUpsideDown = m.optBoolean("isUpsideDown", false),
            primaryLodgePoiId = m.getString("primaryLodgePoiId"),
            defaultHours = OperatingHours(
                openLocal = hoursObj.optString("openLocal", "09:00"),
                weekdayCloseLocal = hoursObj.optString("weekdayCloseLocal", "15:30"),
                weekendCloseLocal = hoursObj.optString("weekendCloseLocal", "16:00"),
                closingWarnBufferMin = hoursObj.optInt("closingWarnBufferMin", 15),
            ),
            bbox = BoundingBox(
                south = bboxObj.getDouble("south"),
                west = bboxObj.getDouble("west"),
                north = bboxObj.getDouble("north"),
                east = bboxObj.getDouble("east"),
            ),
        )

        val g = JSONObject(graphJson)
        val nodes = LinkedHashMap<String, GraphNode>()
        val nodesArr = g.getJSONArray("nodes")
        for (i in 0 until nodesArr.length()) {
            val n = nodesArr.getJSONObject(i)
            val id = n.getString("id")
            nodes[id] = GraphNode(
                id = id,
                lat = n.getDouble("lat"),
                lon = n.getDouble("lon"),
                eleM = n.getDouble("eleM"),
                label = n.optStringOrNull("label"),
            )
        }

        val edges = ArrayList<GraphEdge>()
        val edgesArr = g.getJSONArray("edges")
        for (i in 0 until edgesArr.length()) {
            val e = edgesArr.getJSONObject(i)
            val coordsArr = e.getJSONArray("coords")
            val coords = ArrayList<LatLon>(coordsArr.length())
            for (j in 0 until coordsArr.length()) {
                val pt = coordsArr.getJSONArray(j)
                coords.add(LatLon(pt.getDouble(0), pt.getDouble(1)))
            }
            val profDm = e.optJSONArray("prof")?.let { arr ->
                List(arr.length()) { idx -> arr.optInt(idx, 0) }
            } ?: emptyList()
            val lengthM = e.getDouble("lengthM")
            edges.add(
                GraphEdge(
                    id = e.getString("id"),
                    from = e.getString("from"),
                    to = e.getString("to"),
                    kind = EdgeKind.fromWire(e.getString("kind")),
                    name = e.getString("name"),
                    lengthM = lengthM,
                    eleDeltaM = e.getDouble("eleDeltaM"),
                    avgGradePct = e.getDouble("avgGradePct"),
                    maxGradePct = e.getDouble("maxGradePct"),
                    coords = coords,
                    difficulty = e.optStringOrNull("difficulty")?.let(Difficulty::fromWire),
                    trailId = e.optStringOrNull("trailId"),
                    liftId = e.optStringOrNull("liftId"),
                    statusKey = e.optStringOrNull("statusKey"),
                    durationSec = if (e.has("durationSec") && !e.isNull("durationSec")) e.getDouble("durationSec") else null,
                    isVillageSide = e.optBoolean("isVillageSide", false),
                    isBowl = e.optBoolean("isBowl", false),
                    isGlade = e.optBoolean("isGlade", false),
                    isMogul = e.optBoolean("isMogul", false),
                    gradeReliable = e.optBoolean("gradeReliable", lengthM >= 20.0),
                    steep30Pct = e.optDoubleOrNull("steep30Pct"),
                    flatSkiM = e.optDoubleOrNull("flatSkiM"),
                    flatBoardM = e.optDoubleOrNull("flatBoardM"),
                    isCatTrack = e.optBoolean("isCatTrack", false),
                    isNarrow = e.optBoolean("isNarrow", false),
                    skillRank = e.optDoubleOrNull("skillRank"),
                    note = e.optStringOrNull("note"),
                    profStepM = e.optDoubleOrNull("profStepM"),
                    profStartEleM = e.optDoubleOrNull("profStartEleM"),
                    profDm = profDm,
                )
            )
        }

        val lifts = LinkedHashMap<String, LiftInfo>()
        val liftsArr = g.getJSONArray("lifts")
        for (i in 0 until liftsArr.length()) {
            val l = liftsArr.getJSONObject(i)
            val id = l.getString("id")
            lifts[id] = LiftInfo(
                id = id,
                name = l.getString("name"),
                statusKey = l.optString("statusKey", id),
                type = LiftType.fromWire(l.optStringOrNull("type")),
                occupancy = l.optInt("occupancy", 2),
                speedMps = l.optDouble("speedMps", 2.2),
                durationSec = l.optDouble("durationSec", 180.0),
                lengthM = l.optDouble("lengthM", 0.0),
                verticalM = l.optDouble("verticalM", 0.0),
                baseNodeId = l.getString("baseNodeId"),
                topNodeId = l.getString("topNodeId"),
                baseEleM = l.optDouble("baseEleM", 0.0),
                topEleM = l.optDouble("topEleM", 0.0),
                zone = l.optStringOrNull("zone"),
            )
        }

        val trails = LinkedHashMap<String, TrailInfo>()
        val trailsArr = g.getJSONArray("trails")
        for (i in 0 until trailsArr.length()) {
            val t = trailsArr.getJSONObject(i)
            val id = t.getString("id")
            val profileObj = t.optJSONObject("profile")
            val profile = profileObj?.let { pObj ->
                val dmArr = pObj.optJSONArray("dm")
                val dmList = if (dmArr != null) List(dmArr.length()) { idx -> dmArr.optInt(idx, 0) } else emptyList()
                ElevationProfile(
                    stepM = pObj.optDouble("stepM", 10.0),
                    startEleM = pObj.optDouble("startEleM", t.optDouble("topEleM", 0.0)),
                    dm = dmList,
                )
            }
            trails[id] = TrailInfo(
                id = id,
                name = t.getString("name"),
                statusKey = t.optString("statusKey", id),
                difficulty = Difficulty.fromWire(t.optStringOrNull("difficulty")),
                isVillageSide = t.optBoolean("isVillageSide", false),
                isBowl = t.optBoolean("isBowl", false),
                isGlade = t.optBoolean("isGlade", false),
                isMogul = t.optBoolean("isMogul", false),
                topNodeId = t.getString("topNodeId"),
                bottomNodeId = t.getString("bottomNodeId"),
                topEleM = t.optDouble("topEleM", 0.0),
                bottomEleM = t.optDouble("bottomEleM", 0.0),
                lengthM = t.optDouble("lengthM", 0.0),
                zone = t.optStringOrNull("zone"),
                isCatTrack = t.optBoolean("isCatTrack", false),
                isNarrow = t.optBoolean("isNarrow", false),
                skillRank = t.optDoubleOrNull("skillRank"),
                note = t.optStringOrNull("note"),
                avgGradeDeg = t.optDouble("avgGradeDeg", 0.0),
                maxGradeDeg = t.optDouble("maxGradeDeg", 0.0),
                flatSkiM = t.optDouble("flatSkiM", 0.0),
                flatBoardM = t.optDouble("flatBoardM", 0.0),
                profile = profile,
            )
        }

        val pois = LinkedHashMap<String, PoiInfo>()
        val poisArr: JSONArray = g.getJSONArray("pois")
        for (i in 0 until poisArr.length()) {
            val p = poisArr.getJSONObject(i)
            val id = p.getString("id")
            pois[id] = PoiInfo(
                id = id,
                name = p.getString("name"),
                category = PoiCategory.fromWire(p.optStringOrNull("category")),
                nodeId = p.getString("nodeId"),
                lat = p.getDouble("lat"),
                lon = p.getDouble("lon"),
                eleM = p.optDouble("eleM", 0.0),
                description = p.optString("description", ""),
            )
        }

        val terrainParks = LinkedHashMap<String, TerrainParkInfo>()
        val parksArr = g.optJSONArray("terrainParks")
        if (parksArr != null) {
            for (i in 0 until parksArr.length()) {
                val pk = parksArr.getJSONObject(i)
                val id = pk.getString("id")
                terrainParks[id] = TerrainParkInfo(
                    id = id,
                    name = pk.getString("name"),
                    difficulty = Difficulty.fromWire(pk.optStringOrNull("difficulty")),
                    accessNodeId = pk.getString("accessNodeId"),
                    lat = pk.getDouble("lat"),
                    lon = pk.getDouble("lon"),
                    eleM = pk.optDouble("eleM", 0.0),
                    description = pk.optString("description", ""),
                )
            }
        }

        return ResortGraph(manifest, nodes, edges, lifts, trails, pois, terrainParks)
    }

    private fun JSONObject.optStringOrNull(key: String): String? =
        if (has(key) && !isNull(key)) optString(key).takeIf { it.isNotEmpty() } else null

    private fun JSONObject.optDoubleOrNull(key: String): Double? =
        if (has(key) && !isNull(key)) optDouble(key).takeIf { it.isFinite() } else null
}
