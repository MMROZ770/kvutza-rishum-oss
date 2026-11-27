package org.kvutza.rishum

import android.content.Context
import android.webkit.JavascriptInterface
import org.kvutza.rishum.mesh.Mesh

/**
 * The phone's window.RishumNative (APK 1.7.0): the tablet's bridge and the Bluetooth mesh (docs/mesh-protocol.md, section 8).
 * The page sees meshOffer and runs its side (public/native.mjs, public/offline.mjs): it hands over its waiting marks encrypted to the
 * server, and checks the receipts the app brings back before a mark leaves its queue. Registered only on a phone with Bluetooth Low
 * Energy (Edition.bridge); the tablet keeps Bridge, so its page does not change.
 */
class PhoneBridge(app: Context) : Bridge(app) {
    /** this device's waiting marks: { v: 1, kid, deviceId, items: [ item, … ] }, the full set each time */
    @JavascriptInterface
    fun meshOffer(json: String) { if (allowed()) Mesh.onOffer(json) }

    /** after receipts: { deleted: [ids], rejected: [ids], invalid, unknown } */
    @JavascriptInterface
    fun meshApplied(json: String) { if (allowed()) Mesh.onApplied(json) }

    /** the mesh's state for the page's indicator (MeshState.toJson); "null" when the mesh is off */
    @JavascriptInterface
    fun meshState(): String = if (allowed()) Mesh.stateJson() else "null"

    /** the indicator was tapped: the details window (what goes on, what is missing, and the buttons for it) */
    @JavascriptInterface
    fun meshOpen() { if (allowed()) Main.post { WebHost.currentActivity()?.let { MeshPanel.show(it) } } }
}
