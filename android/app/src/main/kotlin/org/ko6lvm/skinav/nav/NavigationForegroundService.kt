package org.ko6lvm.skinav.nav

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import com.google.android.gms.location.*
import org.ko6lvm.skinav.MainActivity
import org.ko6lvm.skinav.R
import org.ko6lvm.skinav.SkiNavApplication
import org.ko6lvm.skinav.core.nav.GpsFix

/**
 * Active-navigation-only foreground service so skiNav coexists politely with Slopes.
 * Stopped automatically when navigation ends or arrives.
 */
class NavigationForegroundService : Service() {
    private lateinit var fusedClient: FusedLocationProviderClient
    private var currentIntervalMs: Long = SKI_INTERVAL_MS

    private val locationCallback = object : LocationCallback() {
        override fun onLocationResult(result: LocationResult) {
            val loc = result.lastLocation ?: return
            val fix = GpsFix(
                lat = loc.latitude,
                lon = loc.longitude,
                eleM = if (loc.hasAltitude()) loc.altitude else 2350.0,
                speedMps = if (loc.hasSpeed()) loc.speed.toDouble() else 0.0,
                bearingDeg = if (loc.hasBearing()) loc.bearing.toDouble() else 0.0,
                accuracyM = if (loc.hasAccuracy()) loc.accuracy else 15f,
                timestampMs = loc.time.takeIf { it > 0L } ?: System.currentTimeMillis(),
            )
            onLocationFix?.invoke(fix)
        }
    }

    override fun onCreate() {
        super.onCreate()
        fusedClient = LocationServices.getFusedLocationProviderClient(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopUpdates()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_UPDATE_TEXT -> {
                val title = intent.getStringExtra(EXTRA_TITLE) ?: "skiNav"
                val subtitle = intent.getStringExtra(EXTRA_SUBTITLE) ?: ""
                val lowPower = intent.getBooleanExtra(EXTRA_LOW_POWER, false)
                val targetInterval = if (lowPower) LIFT_INTERVAL_MS else SKI_INTERVAL_MS
                if (targetInterval != currentIntervalMs) {
                    currentIntervalMs = targetInterval
                    requestUpdates(currentIntervalMs)
                }
                val nm = getSystemService(NotificationManager::class.java)
                nm.notify(NOTIF_ID, buildNotification(title, subtitle))
                return START_STICKY
            }
            else -> {
                val title = intent?.getStringExtra(EXTRA_TITLE) ?: "Navigating Bear Valley"
                val subtitle = intent?.getStringExtra(EXTRA_SUBTITLE) ?: "Acquiring GPS…"
                val notif = buildNotification(title, subtitle)
                val started = runCatching {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
                    } else {
                        startForeground(NOTIF_ID, notif)
                    }
                }
                if (started.isFailure) {
                    stopSelf()
                    return START_NOT_STICKY
                }
                currentIntervalMs = SKI_INTERVAL_MS
                requestUpdates(currentIntervalMs)
                return START_STICKY
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun requestUpdates(intervalMs: Long) {
        runCatching { fusedClient.removeLocationUpdates(locationCallback) }
        val req = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, intervalMs)
            .setMinUpdateIntervalMillis(intervalMs / 2)
            .build()
        runCatching { fusedClient.requestLocationUpdates(req, locationCallback, Looper.getMainLooper()) }
    }

    private fun stopUpdates() {
        runCatching { fusedClient.removeLocationUpdates(locationCallback) }
    }

    private fun buildNotification(title: String, subtitle: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pi = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Builder(this, SkiNavApplication.NAV_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_skinav)
            .setColor(0xFF6D4EB3.toInt())
            .setContentTitle(title)
            .setContentText(subtitle)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(pi)
            .build()
    }

    override fun onDestroy() {
        stopUpdates()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val NOTIF_ID = 1042
        const val ACTION_START = "org.ko6lvm.skinav.START_NAV"
        const val ACTION_UPDATE_TEXT = "org.ko6lvm.skinav.UPDATE_NAV"
        const val ACTION_STOP = "org.ko6lvm.skinav.STOP_NAV"
        const val EXTRA_TITLE = "title"
        const val EXTRA_SUBTITLE = "subtitle"
        const val EXTRA_LOW_POWER = "low_power"

        private const val SKI_INTERVAL_MS = 1_000L
        private const val LIFT_INTERVAL_MS = 4_000L

        @Volatile
        var onLocationFix: ((GpsFix) -> Unit)? = null

        fun start(context: Context, title: String, subtitle: String) {
            val i = Intent(context, NavigationForegroundService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_SUBTITLE, subtitle)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(i)
            } else {
                context.startService(i)
            }
        }

        fun update(context: Context, title: String, subtitle: String, lowPower: Boolean) {
            val i = Intent(context, NavigationForegroundService::class.java).apply {
                action = ACTION_UPDATE_TEXT
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_SUBTITLE, subtitle)
                putExtra(EXTRA_LOW_POWER, lowPower)
            }
            context.startService(i)
        }

        fun stop(context: Context) {
            runCatching {
                context.stopService(Intent(context, NavigationForegroundService::class.java))
            }
        }
    }
}
