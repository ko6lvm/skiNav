package org.ko6lvm.skinav.data

import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import androidx.core.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import org.ko6lvm.skinav.core.feedback.MapIssueFlag
import org.ko6lvm.skinav.core.feedback.MapIssueStore
import org.ko6lvm.skinav.core.model.Difficulty
import org.ko6lvm.skinav.core.nav.NavigatedRunRecord
import org.ko6lvm.skinav.core.routing.CrowdLevel
import org.ko6lvm.skinav.core.routing.RiderMode
import org.ko6lvm.skinav.core.routing.RoutePreferences
import org.ko6lvm.skinav.core.routing.RoutePriority
import org.ko6lvm.skinav.core.status.ManualOverride
import org.ko6lvm.skinav.core.status.RemoteStatusSnapshot
import org.ko6lvm.skinav.core.status.StatusMerger
import java.io.File

enum class MapThemeMode(val label: String) {
    AUTO("Auto"),
    DAY("Day"),
    DUSK("Dusk"),
}

class LocalStore(private val context: Context) {
    private val prefs = context.getSharedPreferences("skinav_prefs", Context.MODE_PRIVATE)

    fun loadWorkerUrl(): String = prefs.getString("worker_url", DEFAULT_WORKER_URL) ?: DEFAULT_WORKER_URL
    fun saveWorkerUrl(url: String) {
        prefs.edit().putString("worker_url", url.trim()).apply()
    }

    fun loadVoiceEnabled(): Boolean = prefs.getBoolean("voice_enabled", false)
    fun saveVoiceEnabled(enabled: Boolean) {
        prefs.edit().putBoolean("voice_enabled", enabled).apply()
    }

    fun loadIs3dView(): Boolean = prefs.getBoolean("is_3d_view", true)
    fun saveIs3dView(enabled: Boolean) {
        prefs.edit().putBoolean("is_3d_view", enabled).apply()
    }

    fun loadMapThemeMode(): MapThemeMode =
        runCatching { MapThemeMode.valueOf(prefs.getString("map_theme_mode", MapThemeMode.AUTO.name)!!) }
            .getOrDefault(MapThemeMode.AUTO)

    fun saveMapThemeMode(mode: MapThemeMode) {
        prefs.edit().putString("map_theme_mode", mode.name).apply()
    }

    fun loadRecentDestinations(): List<Pair<String, String>> {
        val raw = prefs.getString("recent_destinations", null) ?: return emptyList()
        return runCatching {
            val arr = JSONArray(raw)
            val seen = HashSet<Pair<String, String>>()
            val out = ArrayList<Pair<String, String>>(MAX_RECENT_DESTINATIONS)
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val kind = o.optString("kind").trim()
                val id = o.optString("id").trim()
                if (kind.isEmpty() || id.isEmpty()) continue
                val pair = kind to id
                if (seen.add(pair)) {
                    out.add(pair)
                    if (out.size >= MAX_RECENT_DESTINATIONS) break
                }
            }
            out
        }.getOrDefault(emptyList())
    }

    fun saveRecentDestinations(list: List<Pair<String, String>>) {
        val arr = JSONArray()
        val seen = HashSet<Pair<String, String>>()
        for ((kind, id) in list) {
            val k = kind.trim()
            val i = id.trim()
            if (k.isEmpty() || i.isEmpty()) continue
            val pair = k to i
            if (!seen.add(pair)) continue
            arr.put(JSONObject().put("kind", k).put("id", i))
            if (arr.length() >= MAX_RECENT_DESTINATIONS) break
        }
        prefs.edit().putString("recent_destinations", arr.toString()).apply()
    }

    fun loadPreferences(): RoutePreferences = RoutePreferences(
        maxDifficulty = Difficulty.fromWire(prefs.getString("max_diff", Difficulty.DOUBLE_BLACK.wire)),
        avoidMoguls = prefs.getBoolean("avoid_moguls", false),
        avoidGlades = prefs.getBoolean("avoid_glades", false),
        avoidBowls = prefs.getBoolean("avoid_bowls", false),
        allowVillageSide = prefs.getBoolean("allow_village_side", false),
        priority = runCatching { RoutePriority.valueOf(prefs.getString("priority", "FASTEST")!!) }
            .getOrDefault(RoutePriority.FASTEST),
        crowdLevel = runCatching { CrowdLevel.valueOf(prefs.getString("crowd_level", "QUIET")!!) }
            .getOrDefault(CrowdLevel.QUIET),
        riderMode = runCatching { RiderMode.valueOf(prefs.getString("rider_mode", "SKI")!!) }
            .getOrDefault(RiderMode.SKI),
    )

    fun savePreferences(p: RoutePreferences) {
        prefs.edit()
            .putString("max_diff", p.maxDifficulty.wire)
            .putBoolean("avoid_moguls", p.avoidMoguls)
            .putBoolean("avoid_glades", p.avoidGlades)
            .putBoolean("avoid_bowls", p.avoidBowls)
            .putBoolean("allow_village_side", p.allowVillageSide)
            .putString("priority", p.priority.name)
            .putString("crowd_level", p.crowdLevel.name)
            .putString("rider_mode", p.riderMode.name)
            .apply()
    }

    fun loadManualOverrides(bucket: String): Map<String, ManualOverride> {
        val raw = prefs.getString("manual_$bucket", null) ?: return emptyMap()
        return runCatching {
            val obj = JSONObject(raw)
            val out = LinkedHashMap<String, ManualOverride>()
            val keys = obj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val v = obj.getJSONObject(k)
                out[k] = ManualOverride(v.getBoolean("isOpen"), v.getLong("setAtEpochMs"))
            }
            out
        }.getOrDefault(emptyMap())
    }

    fun saveManualOverrides(bucket: String, map: Map<String, ManualOverride>) {
        val obj = JSONObject()
        for ((k, v) in map) {
            obj.put(k, JSONObject().put("isOpen", v.isOpen).put("setAtEpochMs", v.setAtEpochMs))
        }
        prefs.edit().putString("manual_$bucket", obj.toString()).apply()
    }

    private fun atomicWriteText(file: File, text: String) {
        val af = AtomicFile(file)
        val fos = af.startWrite()
        try {
            fos.write(text.toByteArray(Charsets.UTF_8))
            af.finishWrite(fos)
        } catch (t: Throwable) {
            af.failWrite(fos)
            throw t
        }
    }

    fun saveRemoteStatusJson(jsonStr: String) {
        atomicWriteText(File(context.filesDir, "remote_status.json"), jsonStr)
    }

    fun loadRemoteStatusSnapshot(): RemoteStatusSnapshot? {
        val f = File(context.filesDir, "remote_status.json")
        if (!f.isFile) return null
        return runCatching { StatusMerger.parseWorkerStatusJson(f.readText(Charsets.UTF_8)) }.getOrNull()
    }

    fun loadNavigatedRuns(): List<NavigatedRunRecord> {
        val f = File(context.filesDir, "navigated_runs.json")
        if (!f.isFile) return emptyList()
        return runCatching {
            val arr = JSONArray(f.readText(Charsets.UTF_8))
            List(arr.length()) { idx ->
                val o = arr.getJSONObject(idx)
                NavigatedRunRecord(
                    id = o.getString("id"),
                    startLabel = o.getString("startLabel"),
                    destinationLabel = o.getString("destinationLabel"),
                    viaSummary = o.optString("viaSummary", ""),
                    startedAtMs = o.optLong("startedAtMs", 0L),
                    endedAtMs = o.optLong("endedAtMs", 0L),
                    completed = o.optBoolean("completed", true),
                    rerouteCount = o.optInt("rerouteCount", 0),
                )
            }
        }.getOrDefault(emptyList())
    }

    fun saveNavigatedRuns(runs: List<NavigatedRunRecord>) {
        val arr = JSONArray()
        for (r in runs.take(100)) {
            arr.put(
                JSONObject()
                    .put("id", r.id)
                    .put("startLabel", r.startLabel)
                    .put("destinationLabel", r.destinationLabel)
                    .put("viaSummary", r.viaSummary)
                    .put("startedAtMs", r.startedAtMs)
                    .put("endedAtMs", r.endedAtMs)
                    .put("completed", r.completed)
                    .put("rerouteCount", r.rerouteCount)
            )
        }
        atomicWriteText(File(context.filesDir, "navigated_runs.json"), arr.toString())
    }

    fun loadIssueFlags(): List<MapIssueFlag> {
        val f = File(context.filesDir, "issue_flags.json")
        if (!f.isFile) return emptyList()
        return runCatching { MapIssueStore.fromJson(f.readText(Charsets.UTF_8)) }.getOrDefault(emptyList())
    }

    fun saveIssueFlags(flags: List<MapIssueFlag>) {
        atomicWriteText(File(context.filesDir, "issue_flags.json"), MapIssueStore.toJson(flags))
    }

    fun shareIssueFlagsGeoJson(flags: List<MapIssueFlag>) {
        val exportDir = File(context.cacheDir, "exports").apply { mkdirs() }
        val outFile = File(exportDir, "skinav-bear-valley-flags.geojson")
        outFile.writeText(MapIssueStore.toGeoJson(flags), Charsets.UTF_8)
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", outFile)
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "application/geo+json"
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_SUBJECT, "skiNav Bear Valley Map Issue Flags")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(Intent.createChooser(intent, "Export Map Flags (GeoJSON)").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    companion object {
        const val DEFAULT_WORKER_URL = "https://skinav-api.ko6lvm.org"
        const val MAX_RECENT_DESTINATIONS = 8
    }
}
