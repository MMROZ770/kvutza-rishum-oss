# The JavaScript bridge: the site calls these methods by name (window.RishumNative.*).
-keepclassmembers class org.kvutza.rishum.Bridge {
    @android.webkit.JavascriptInterface <methods>;
}
# APK 1.7.0: the phone's bridge adds the Bluetooth mesh's methods (PhoneBridge extends Bridge)
-keepclassmembers class * extends org.kvutza.rishum.Bridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes JavascriptInterface
# Components named in the manifest are kept by the default rules; the device admin receiver is also named in the QR code.
-keep class org.kvutza.rishum.kiosk.AdminReceiver
