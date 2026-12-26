package com.nym.bar

import android.content.Context
import android.os.Build
import android.util.Log
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import org.torproject.arti.ArtiNative
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.Executors

object NymTor {
    const val CHANNEL = "app.nymchat/tor"
    private const val TAG = "NymTor"
    private const val RETRY_MIN_MS = 2_000L
    private const val RETRY_MAX_MS = 60_000L

    private val lock = Object()
    private val worker = Executors.newSingleThreadExecutor()

    private var wanted = false
    private var running = false
    private var restart = false
    private var erase = false
    private var resident = false
    private var port = 0
    private var state = "off"

    private val supported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O

    fun register(messenger: BinaryMessenger, context: Context) {
        val dir = File(context.applicationContext.noBackupFilesDir, "tor")
        MethodChannel(messenger, CHANNEL).setMethodCallHandler { call, result ->
            when (call.method) {
                "supported" -> result.success(supported)
                "start" -> result.success(start(dir, false))
                "restart" -> result.success(start(dir, true))
                "stop" -> {
                    stop(dir, false)
                    result.success(null)
                }
                "wipe" -> {
                    val again = synchronized(lock) { wanted }
                    stop(dir, true)
                    if (again) start(dir, false)
                    result.success(null)
                }
                "dormant" -> {
                    val on = call.arguments as? Boolean ?: false
                    if (synchronized(lock) { state == "ready" }) {
                        Thread {
                            try {
                                ArtiNative.setDormant(on)
                            } catch (_: Throwable) {
                            }
                        }.start()
                    }
                    result.success(null)
                }
                else -> result.notImplemented()
            }
        }
    }

    private fun status(): Map<String, Any> = mapOf("state" to state, "port" to port)

    private fun start(dir: File, again: Boolean): Map<String, Any> {
        if (!supported) return mapOf("state" to "unsupported")
        synchronized(lock) {
            wanted = true
            if (again && state == "ready") {
                restart = true
                state = "starting"
                port = 0
                lock.notifyAll()
            }
            if (state == "off") {
                state = "starting"
                restart = running
                lock.notifyAll()
            }
            if (!running) {
                running = true
                worker.execute { run(dir) }
            }
            return status()
        }
    }

    private fun stop(dir: File, wipe: Boolean) {
        synchronized(lock) {
            wanted = false
            state = "off"
            port = 0
            if (wipe) erase = true
            lock.notifyAll()
            if (!running && wipe) {
                running = true
                worker.execute { run(dir) }
            }
        }
    }

    private fun run(dir: File) {
        var wait = RETRY_MIN_MS
        while (true) {
            synchronized(lock) {
                if (erase) {
                    erase = false
                    dir.deleteRecursively()
                }
                if (!wanted) {
                    running = false
                    return
                }
            }
            val bound = open(dir)
            synchronized(lock) {
                if (bound > 0 && wanted && !erase) {
                    port = bound
                    state = "ready"
                    restart = false
                    wait = RETRY_MIN_MS
                    while (wanted && !erase && !restart) lock.wait()
                } else if (wanted && !erase) {
                    state = "failing"
                    lock.wait(wait)
                    wait = minOf(wait * 2, RETRY_MAX_MS)
                }
            }
            close()
        }
    }

    private fun open(dir: File): Int {
        return try {
            dir.mkdirs()
            if (!resident) {
                if (ArtiNative.initialize(dir.absolutePath) != 0) return 0
                resident = true
            }
            val free = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { it.localPort }
            if (ArtiNative.startSocksProxy(free) == 0) free else 0
        } catch (e: Throwable) {
            Log.w(TAG, "start failed: ${e.javaClass.simpleName}")
            0
        }
    }

    private fun close() {
        try {
            ArtiNative.stop()
        } catch (_: Throwable) {
        }
    }
}
