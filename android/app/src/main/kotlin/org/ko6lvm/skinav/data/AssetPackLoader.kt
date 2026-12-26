package org.ko6lvm.skinav.data

import android.content.Context
import org.ko6lvm.skinav.core.model.ResortGraph
import org.ko6lvm.skinav.core.pack.ResortPackLoader

data class LoadedResortPack(
    val graph: ResortGraph,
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

        return LoadedResortPack(graph = graph)
    }
}
