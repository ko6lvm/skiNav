package org.ko6lvm.skinav

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Build
import org.maplibre.android.MapLibre

class SkiNavApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        MapLibre.getInstance(this)
        ensureNotificationChannel()
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NotificationManager::class.java)
            val channel = NotificationChannel(
                NAV_CHANNEL_ID,
                "Active Navigation",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "Shown only while skiNav is actively navigating a route"
                setShowBadge(false)
            }
            nm.createNotificationChannel(channel)
        }
    }

    companion object {
        const val NAV_CHANNEL_ID = "skinav_active_nav"
    }
}
