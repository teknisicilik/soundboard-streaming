package com.teknisicilik.soundboard.net

import android.content.Context
import android.content.ContentResolver
import android.net.Uri
import android.net.wifi.WifiManager
import android.provider.OpenableColumns
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException

/** Finds PCs running Soundboard Streaming on the local network with a UDP broadcast. */
object Discovery {
    private const val MESSAGE = "SBS_DISCOVER"

    suspend fun scan(context: Context, timeoutMs: Int = 1600): List<DiscoveredServer> = withContext(Dispatchers.IO) {
        val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        val lock = wifi?.createMulticastLock("sbs-discovery")?.apply {
            setReferenceCounted(false)
            runCatching { acquire() }
        }
        val found = LinkedHashMap<String, DiscoveredServer>()
        try {
            DatagramSocket().use { sock ->
                sock.broadcast = true
                sock.soTimeout = 250
                val payload = MESSAGE.toByteArray()
                val targets = broadcastAddresses() + InetAddress.getByName("255.255.255.255")
                val end = System.currentTimeMillis() + timeoutMs
                var nextSend = 0L
                val buf = ByteArray(2048)
                while (System.currentTimeMillis() < end) {
                    if (System.currentTimeMillis() >= nextSend) {
                        for (addr in targets.distinct()) {
                            runCatching { sock.send(DatagramPacket(payload, payload.size, addr, DISCOVERY_PORT)) }
                        }
                        nextSend = System.currentTimeMillis() + 500
                    }
                    try {
                        val pkt = DatagramPacket(buf, buf.size)
                        sock.receive(pkt)
                        val o = JSONObject(String(pkt.data, 0, pkt.length))
                        if (o.optString("t") == "sbs") {
                            val host = pkt.address.hostAddress ?: continue
                            found[host] = DiscoveredServer(o.optString("name", host), host, o.optInt("port", DEFAULT_PORT))
                        }
                    } catch (_: SocketTimeoutException) {
                    } catch (_: Exception) {
                    }
                }
            }
        } finally {
            runCatching { lock?.release() }
        }
        found.values.toList()
    }

    private fun broadcastAddresses(): List<InetAddress> = runCatching {
        NetworkInterface.getNetworkInterfaces().toList()
            .filter { it.isUp && !it.isLoopback }
            .flatMap { it.interfaceAddresses }
            .filter { it.address is Inet4Address }
            .mapNotNull { it.broadcast }
    }.getOrDefault(emptyList())
}

/** Sends an audio file picked on the phone to the PC library. */
object Uploader {
    suspend fun upload(
        http: OkHttpClient,
        resolver: ContentResolver,
        target: Target,
        uri: Uri,
        bankId: String?,
    ): Result<String> = withContext(Dispatchers.IO) {
        runCatching {
            var name = displayName(resolver, uri) ?: "sound"
            if (!name.contains('.')) {
                val ext = resolver.getType(uri)?.let {
                    android.webkit.MimeTypeMap.getSingleton().getExtensionFromMimeType(it)
                } ?: "mp3"
                name = "$name.$ext"
            }
            val bytes = resolver.openInputStream(uri)?.use { it.readBytes() } ?: error("File tidak bisa dibaca")
            if (bytes.size > 100 * 1024 * 1024) error("File terlalu besar (maks 100 MB)")
            val url = HttpUrl.Builder()
                .scheme("http").host(target.host).port(target.port)
                .addPathSegment("upload")
                .addQueryParameter("name", name)
                .apply { if (!bankId.isNullOrBlank()) addQueryParameter("bank", bankId) }
                .build()
            val req = Request.Builder()
                .url(url)
                .header("X-Pin", target.pin)
                .post(bytes.toRequestBody("application/octet-stream".toMediaType()))
                .build()
            http.newCall(req).execute().use { res ->
                val body = JSONObject(res.body?.string().orEmpty().ifBlank { "{}" })
                if (!res.isSuccessful || !body.optBoolean("ok")) error(body.optString("error", "Upload gagal (${res.code})"))
                body.optString("name", name)
            }
        }
    }

    private fun displayName(resolver: ContentResolver, uri: Uri): String? =
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        }
}
