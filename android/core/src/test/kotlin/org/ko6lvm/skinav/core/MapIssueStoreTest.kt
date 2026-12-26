package org.ko6lvm.skinav.core

import org.json.JSONObject
import org.ko6lvm.skinav.core.feedback.IssueTag
import org.ko6lvm.skinav.core.feedback.MapIssueFlag
import org.ko6lvm.skinav.core.feedback.MapIssueStore
import kotlin.test.*

class MapIssueStoreTest {
    @Test
    fun roundTripsJsonAndExportsGeoJson() {
        val flags = listOf(
            MapIssueFlag(
                id = "f1",
                resortId = "bear-valley",
                lat = 38.489,
                lon = -120.049,
                eleM = 2400.5,
                nearestEdgeId = "e:12",
                nearestName = "Lodge Run",
                tag = IssueTag.FLAT,
                note = "Cat track flattens out near bend",
                createdAtEpochMs = 1798236000000L,
            )
        )
        val decoded = MapIssueStore.fromJson(MapIssueStore.toJson(flags))
        assertEquals(1, decoded.size)
        assertEquals(IssueTag.FLAT, decoded[0].tag)
        assertEquals("Lodge Run", decoded[0].nearestName)

        val geo = JSONObject(MapIssueStore.toGeoJson(flags))
        assertEquals("FeatureCollection", geo.getString("type"))
        val f0 = geo.getJSONArray("features").getJSONObject(0)
        assertEquals("Point", f0.getJSONObject("geometry").getString("type"))
        assertEquals(-120.049, f0.getJSONObject("geometry").getJSONArray("coordinates").getDouble(0), 1e-6)
        assertEquals("flat", f0.getJSONObject("properties").getString("tag"))
    }
}
