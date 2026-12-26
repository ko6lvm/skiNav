package org.ko6lvm.skinav.data

import okhttp3.OkHttpClient
import okhttp3.Request
import org.ko6lvm.skinav.core.status.RemoteStatusSnapshot
import org.ko6lvm.skinav.core.status.StatusMerger
import java.util.concurrent.TimeUnit

class StatusApiClient {
    private val client = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(10, TimeUnit.SECONDS)
        .build()

    fun fetchStatus(baseUrl: String, resortId: String): Pair<String, RemoteStatusSnapshot> {
        val cleanBase = baseUrl.trim().trimEnd('/')
        require(cleanBase.startsWith("https://") || cleanBase.startsWith("http://")) {
            "Status Worker URL must start with https://"
        }
        val url = "$cleanBase/v1/status/$resortId"
        val req = Request.Builder()
            .url(url)
            .header("Accept", "application/json")
            .build()
        client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) {
                error("Status Worker returned HTTP ${resp.code}")
            }
            val body = resp.body?.string() ?: error("Empty status response")
            val parsed = StatusMerger.parseWorkerStatusJson(body)
            return body to parsed
        }
    }
}
