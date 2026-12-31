# OkHttp 在 release + minify 时需要保留的规则
-dontwarn okhttp3.**
-dontwarn okio.**
-keep class okhttp3.** { *; }
-keep class okio.** { *; }
-keepclassmembers class com.fnos.walkie.** { *; }
