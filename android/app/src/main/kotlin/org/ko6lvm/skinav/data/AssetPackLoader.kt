package org.ko6lvm.skinav.data

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import org.json.JSONObject
import org.ko6lvm.skinav.core.model.ResortGraph
import org.ko6lvm.skinav.core.pack.ResortPackLoader
import org.ko6lvm.skinav.core.terrain.DemElevationGrid

data class HillshadeBounds(
    val north: Double,
    val south: Double,
    val west: Double,
    val east: Double,
)

data class LoadedResortPack(
    val graph: ResortGraph,
    val hillshadeBitmap: Bitmap,
    val hillshadeBounds: HillshadeBounds,
    val demGrid: DemElevationGrid,
    val contoursGeoJson: String,
    val trailsGeoJson: String,
    val liftsGeoJson: String,
    val poisGeoJson: String,
    val zonesGeoJson: String,
    val parksGeoJson: String,
)

object AssetPackLoader {
    fun loadPack(context: Context, packId: String = "bear-valley"): LoadedResortPack {
        val base = "packs/$packId"
        val am = context.assets

        fun readText(rel: String): String =
            am.open("$base/$rel").bufferedReader(Charsets.UTF_8).use { it.readText() }

        val manifestJson = readText("manifest.json")
        val graphJson = readText("graph.json")
        val graph = ResortPackLoader.load(manifestJson, graphJson)

        val hsBitmap = am.open("$base/map/hillshade.png").use { BitmapFactory.decodeStream(it) }
            ?: error("Failed to decode hillshade.png for pack $packId")
        val bndObj = JSONObject(readText("map/hillshade_bounds.json"))
        val bounds = HillshadeBounds(
            north = bndObj.getDouble("north"),
            south = bndObj.getDouble("south"),
            west = bndObj.getDouble("west"),
            east = bndObj.getDouble("east"),
        )

        return LoadedResortPack(
            graph = graph,
            hillshadeBitmap = hsBitmap,
            hillshadeBounds = bounds,
            demGrid = DemElevationGrid.fromJson(readText("map/dem_grid.json")),
            contoursGeoJson = readText("map/contours.geojson"),
            trailsGeoJson = readText("map/trails.geojson"),
            liftsGeoJson = readText("map/lifts.geojson"),
            poisGeoJson = readText("map/pois.geojson"),
            zonesGeoJson = readText("map/zones.geojson"),
            parksGeoJson = readText("map/parks.geojson"),
        )
    }
}
