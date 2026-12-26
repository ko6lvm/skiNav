package org.ko6lvm.skinav

import android.Manifest
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import org.ko6lvm.skinav.state.AppController
import org.ko6lvm.skinav.ui.MainScreen
import org.ko6lvm.skinav.ui.theme.SkiNavTheme

class MainActivity : ComponentActivity() {
    private lateinit var controller: AppController

    private val permLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { _ -> }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
        )
        super.onCreate(savedInstanceState)
        controller = (application as SkiNavApplication).controller
        if (!controller.hasLocationPermission()) {
            requestRuntimePermissions()
        }
        setContent {
            SkiNavTheme {
                MainScreen(
                    controller = controller,
                    onRequestLocationPermission = ::requestRuntimePermissions,
                )
            }
        }
    }

    private fun requestRuntimePermissions() {
        val wanted = buildList {
            add(Manifest.permission.ACCESS_FINE_LOCATION)
            add(Manifest.permission.ACCESS_COARSE_LOCATION)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                add(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
        permLauncher.launch(wanted.toTypedArray())
    }
}
