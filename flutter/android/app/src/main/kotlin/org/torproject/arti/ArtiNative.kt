package org.torproject.arti

import androidx.annotation.Keep

@Keep
object ArtiNative {
    init {
        System.loadLibrary("arti_android")
    }

    external fun initialize(dataDir: String): Int

    external fun startSocksProxy(port: Int): Int

    external fun setDormant(dormant: Boolean): Int

    external fun stop(): Int
}
