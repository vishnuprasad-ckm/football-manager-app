# Keep the methods the web page calls through window.AndroidBridge.
-keepclassmembers class com.kickoff.manager.MainActivity$Bridge {
    @android.webkit.JavascriptInterface <methods>;
}
