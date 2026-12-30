package com.nym.bar

import android.content.Context
import android.os.Build
import android.os.Process
import android.util.Log
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import org.torproject.arti.ArtiNative
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.Executors

object NymTor {
    const val CHANNEL = "app.nymchat/tor"
    private const val TAG = "NymTor"
    private const val RETRY_MIN_MS = 2_000L
    private const val RETRY_MAX_MS = 60_000L

    private val lock = Object()
    private val worker = Executors.newSingleThreadExecutor()
    private val rng = SecureRandom()

    private var wanted = false
    private var running = false
    private var restart = false
    private var erase = false
    private var resident = false
    private var port = 0
    private var secret = ""
    private var guardSocket: ServerSocket? = null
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

    private fun status(): Map<String, Any> =
        if (state == "ready" && secret.isNotEmpty()) {
            mapOf("state" to state, "port" to port, "secret" to secret)
        } else {
            mapOf("state" to state, "port" to port)
        }

    private fun start(dir: File, again: Boolean): Map<String, Any> {
        if (!supported) return mapOf("state" to "unsupported")
        synchronized(lock) {
            wanted = true
            if (again && state == "ready") {
                restart = true
                state = "starting"
                port = 0
                secret = ""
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
            secret = ""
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
            val freshSecret = newSecret()
            val bound = open(dir, freshSecret)
            synchronized(lock) {
                if (bound > 0 && wanted && !erase) {
                    port = bound
                    secret = freshSecret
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

    private fun newSecret(): String {
        val bytes = ByteArray(32)
        rng.nextBytes(bytes)
        return bytes.joinToString("") { "%02x".format(it) }
    }

    private fun open(dir: File, expectedSecret: String): Int {
        var guard: ServerSocket? = null
        return try {
            dir.mkdirs()
            if (!resident) {
                if (ArtiNative.initialize(dir.absolutePath) != 0) return 0
                resident = true
            }
            val loopback = InetAddress.getByName("127.0.0.1")
            guard = ServerSocket(0, 50, loopback)
            var artiPort = 0
            for (attempt in 0 until 16) {
                val candidate = 20_000 + rng.nextInt(40_000)
                if (candidate == guard.localPort) continue
                val free = try {
                    ServerSocket(candidate, 1, loopback).use { true }
                } catch (_: Throwable) {
                    false
                }
                if (free && ArtiNative.startSocksProxy(candidate) == 0) {
                    artiPort = candidate
                    break
                }
            }
            if (artiPort == 0) {
                guard.close()
                return 0
            }
            synchronized(lock) {
                guardSocket = guard
            }
            val server = guard
            Thread({ acceptLoop(server, artiPort, expectedSecret) }, "nym-tor-guard").apply {
                isDaemon = true
                start()
            }
            server.localPort
        } catch (e: Throwable) {
            try {
                guard?.close()
            } catch (_: Throwable) {
            }
            Log.w(TAG, "start failed: ${e.javaClass.simpleName}")
            0
        }
    }

    private fun acceptLoop(server: ServerSocket, artiPort: Int, expectedSecret: String) {
        val secretBytes = expectedSecret.toByteArray(StandardCharsets.UTF_8)
        while (!server.isClosed) {
            val client = try {
                server.accept()
            } catch (_: Throwable) {
                break
            }
            Thread({ handleClient(client, artiPort, secretBytes) }, "nym-tor-conn").apply {
                isDaemon = true
                start()
            }
        }
    }

    private fun readExact(inp: InputStream, n: Int): ByteArray? {
        val buf = ByteArray(n)
        var off = 0
        while (off < n) {
            val r = inp.read(buf, off, n - off)
            if (r <= 0) return null
            off += r
        }
        return buf
    }

    private fun ownsLoopbackClient(client: Socket): Boolean {
        val addr = client.inetAddress ?: return false
        if (!addr.isLoopbackAddress) return false
        val remotePort = client.port
        val localPort = client.localPort
        if (remotePort <= 0 || localPort <= 0) return false
        val remHex = "%04X".format(remotePort)
        val locHex = "%04X".format(localPort)
        val myUid = Process.myUid().toString()
        var sawTable = false
        for (path in arrayOf("/proc/net/tcp", "/proc/net/tcp6")) {
            val lines = try {
                File(path).readLines()
            } catch (_: Throwable) {
                continue
            }
            if (lines.size <= 1) continue
            for (i in 1 until lines.size) {
                val cols = lines[i].trim().split(Regex("\\s+"))
                if (cols.size < 8) continue
                sawTable = true
                val local = cols[1]
                val rem = cols[2]
                if (local.endsWith(":$remHex", ignoreCase = true) &&
                    rem.endsWith(":$locHex", ignoreCase = true)
                ) {
                    return cols[7] == myUid
                }
            }
        }
        // Android 10+ hides /proc/net/tcp via SELinux; fall back to the RFC 1929 secret check.
        return !sawTable
    }

    private fun handleClient(client: Socket, artiPort: Int, expectedSecret: ByteArray) {
        var upstream: Socket? = null
        try {
            if (!ownsLoopbackClient(client)) return
            client.tcpNoDelay = true
            client.soTimeout = 15_000
            val cIn = client.getInputStream()
            val cOut = client.getOutputStream()

            val head = readExact(cIn, 2) ?: return
            if (head[0].toInt() != 5) return
            val nMethods = head[1].toInt() and 0xFF
            val methods = readExact(cIn, nMethods) ?: return
            if (!methods.any { it.toInt() == 2 }) {
                cOut.write(byteArrayOf(5, 0xFF.toByte()))
                cOut.flush()
                return
            }
            cOut.write(byteArrayOf(5, 2))
            cOut.flush()

            val authVer = readExact(cIn, 2) ?: return
            if (authVer[0].toInt() != 1) return
            val uLen = authVer[1].toInt() and 0xFF
            val user = readExact(cIn, uLen) ?: return
            val pLenBuf = readExact(cIn, 1) ?: return
            val pLen = pLenBuf[0].toInt() and 0xFF
            val pass = readExact(cIn, pLen) ?: return

            val colonIdx = pass.indexOf(':'.code.toByte())
            val token = if (colonIdx >= 0) pass.copyOfRange(0, colonIdx) else pass
            val userOk = MessageDigest.isEqual(user, "nym".toByteArray(StandardCharsets.UTF_8))
            val passOk = MessageDigest.isEqual(token, expectedSecret)
            if (!userOk || !passOk) {
                cOut.write(byteArrayOf(1, 1))
                cOut.flush()
                return
            }

            upstream = Socket("127.0.0.1", artiPort).apply {
                tcpNoDelay = true
            }
            val uIn = upstream.getInputStream()
            val uOut = upstream.getOutputStream()

            // Forward RFC 1929 credentials to Arti so each destination gets its own Tor circuit.
            uOut.write(byteArrayOf(5, 2, 2, 0))
            uOut.flush()
            val uChoice = readExact(uIn, 2) ?: return
            if (uChoice[0].toInt() != 5) return
            if (uChoice[1].toInt() == 2) {
                uOut.write(byteArrayOf(1, uLen.toByte()))
                uOut.write(user)
                uOut.write(byteArrayOf(pLen.toByte()))
                uOut.write(pass)
                uOut.flush()
                val uAuth = readExact(uIn, 2) ?: return
                if (uAuth[1].toInt() != 0) {
                    cOut.write(byteArrayOf(1, 1))
                    cOut.flush()
                    return
                }
            } else if (uChoice[1].toInt() != 0) {
                cOut.write(byteArrayOf(1, 1))
                cOut.flush()
                return
            }

            cOut.write(byteArrayOf(1, 0))
            cOut.flush()
            client.soTimeout = 0

            val pump = Thread({ pipe(uIn, cOut, client) }, "nym-tor-rx").apply {
                isDaemon = true
                start()
            }
            pipe(cIn, uOut, upstream)
            pump.join(2_000)
        } catch (_: Throwable) {
        } finally {
            try {
                upstream?.close()
            } catch (_: Throwable) {
            }
            try {
                client.close()
            } catch (_: Throwable) {
            }
        }
    }

    private fun pipe(inp: InputStream, out: OutputStream, peer: Socket) {
        val buf = ByteArray(16 * 1024)
        try {
            while (true) {
                val n = inp.read(buf)
                if (n < 0) break
                out.write(buf, 0, n)
                out.flush()
            }
        } catch (_: Throwable) {
        } finally {
            try {
                peer.close()
            } catch (_: Throwable) {
            }
        }
    }

    private fun close() {
        val g = synchronized(lock) {
            val cur = guardSocket
            guardSocket = null
            secret = ""
            cur
        }
        try {
            g?.close()
        } catch (_: Throwable) {
        }
        try {
            ArtiNative.stop()
        } catch (_: Throwable) {
        }
    }
}
