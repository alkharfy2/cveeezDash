# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# ─── Capacitor + plugins ──────────────────────────────────────
-keep class com.getcapacitor.** { *; }
-keep class com.capacitorjs.** { *; }
-keepclassmembers class * {
    @com.getcapacitor.annotation.CapacitorPlugin *;
    @com.getcapacitor.PluginMethod *;
}
-keep @com.getcapacitor.annotation.CapacitorPlugin public class *
-keep public class * extends com.getcapacitor.Plugin

# ─── WebView JS interface safety ──────────────────────────────
-keepattributes JavascriptInterface
-keep class * implements android.webkit.JavascriptInterface { *; }

# ─── Firebase / FCM ───────────────────────────────────────────
-keep class com.google.firebase.** { *; }
-keep class com.google.android.gms.** { *; }
-dontwarn com.google.firebase.**

# ─── Cordova Compatibility (Capacitor uses some Cordova bridges) ─
-keep class org.apache.cordova.** { *; }
-dontwarn org.apache.cordova.**

# ─── Keep model classes (Gson/JSON serialization) ─────────────
-keepclassmembers class ** {
    @com.google.gson.annotations.SerializedName <fields>;
}

# ─── @capacitor-firebase/authentication — ignore unused providers ──
# We only use email/password — Facebook/Google/Apple/Twitter SDKs not bundled
-dontwarn com.facebook.**
-dontwarn com.google.android.gms.auth.api.signin.**
-dontwarn com.google.android.gms.common.SignInButton
-dontwarn com.google.firebase.auth.OAuthProvider
-dontwarn com.google.firebase.auth.PlayGamesAuthProvider
-dontwarn io.capawesome.capacitorjs.plugins.firebase.authentication.handlers.FacebookAuthProviderHandler
-dontwarn io.capawesome.capacitorjs.plugins.firebase.authentication.handlers.GameCenterAuthProviderHandler
-dontwarn io.capawesome.capacitorjs.plugins.firebase.authentication.handlers.GoogleAuthProviderHandler
-dontwarn io.capawesome.capacitorjs.plugins.firebase.authentication.handlers.PlayGamesAuthProviderHandler
-keep class io.capawesome.capacitorjs.plugins.firebase.authentication.** { *; }
