package com.nym.bar

import android.content.Context

object PlayIntegrity {
    fun requestToken(context: Context, challenge: String, onResult: (String?, String?) -> Unit) {
        onResult(null, "unavailable")
    }
}
