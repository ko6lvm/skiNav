package org.ko6lvm.skinav.core.feedback

import org.json.JSONArray
import org.json.JSONObject

enum class IssueTag(val wire: String, val label: String) {
    FLAT("flat", "Flat / Traverse"),
    WRONG_NAME("wrong_name", "Wrong Name"),
    MISSING_JUNCTION("missing_junction", "Missing Junction"),
    SIGNAGE("signage", "Signage"),
    CLOSED("closed", "Closed"),
    HAZARD("hazard", "Hazard"),
    OTHER("other", "Other");

    companion object {
        fun fromWire(value: String): IssueTag =
            entries.firstOrNull { it.wire == value } ?: OTHER
    }
}

data class MapIssueFlag(
    val id: String,
    val resortId: String,
    val lat: Double,
    val lon: Double,
    val eleM: Double,
    val nearestEdgeId: String?,
    val nearestName: String?,
    val tag: IssueTag,
    val note: String,
    val createdAtEpochMs: Long,
)

object MapIssueStore {
    fun toJson(flags: List<MapIssueFlag>): String {
        val arr = JSONArray()
        for (f in flags) {
            arr.put(
                JSONObject()
                    .put("id", f.id)
                    .put("resortId", f.resortId)
                    .put("lat", f.lat)
                    .put("lon", f.lon)
                    .put("eleM", f.eleM)
                    .put("nearestEdgeId", f.nearestEdgeId ?: JSONObject.NULL)
                    .put("nearestName", f.nearestName ?: JSONObject.NULL)
                    .put("tag", f.tag.wire)
                    .put("note", f.note)
                    .put("createdAtEpochMs", f.createdAtEpochMs)
            )
        }
        return arr.toString()
    }

    fun fromJson(raw: String): List<MapIssueFlag> {
        if (raw.isBlank()) return emptyList()
        val arr = JSONArray(raw)
        val out = ArrayList<MapIssueFlag>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.getJSONObject(i)
            out.add(
                MapIssueFlag(
                    id = o.getString("id"),
                    resortId = o.getString("resortId"),
                    lat = o.getDouble("lat"),
                    lon = o.getDouble("lon"),
                    eleM = o.optDouble("eleM", 0.0),
                    nearestEdgeId = if (o.isNull("nearestEdgeId")) null else o.optString("nearestEdgeId"),
                    nearestName = if (o.isNull("nearestName")) null else o.optString("nearestName"),
                    tag = IssueTag.fromWire(o.optString("tag", "other")),
                    note = o.optString("note", ""),
                    createdAtEpochMs = o.optLong("createdAtEpochMs", 0L),
                )
            )
        }
        return out
    }

    /** Export flags as RFC 7946 GeoJSON FeatureCollection for merging into overrides.json. */
    fun toGeoJson(flags: List<MapIssueFlag>): String {
        val features = JSONArray()
        for (f in flags) {
            features.put(
                JSONObject()
                    .put("type", "Feature")
                    .put(
                        "geometry",
                        JSONObject()
                            .put("type", "Point")
                            .put("coordinates", JSONArray().put(f.lon).put(f.lat).put(f.eleM))
                    )
                    .put(
                        "properties",
                        JSONObject()
                            .put("id", f.id)
                            .put("resortId", f.resortId)
                            .put("tag", f.tag.wire)
                            .put("note", f.note)
                            .put("nearestEdgeId", f.nearestEdgeId ?: JSONObject.NULL)
                            .put("nearestName", f.nearestName ?: JSONObject.NULL)
                            .put("createdAtEpochMs", f.createdAtEpochMs)
                    )
            )
        }
        return JSONObject()
            .put("type", "FeatureCollection")
            .put("features", features)
            .toString(2)
    }
}
