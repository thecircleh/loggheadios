# R8 keep rules for the game-camera plugin. Applied to the app automatically
# (consumerProguardFiles), so they survive `npx cap add android` on every build.

# The plugin itself is small; keep it whole so Capacitor can call into it by name.
-keep class app.loggerhead.gamecamera.** { *; }

# RootEncoder (RTMP/RTMPS streaming) loads encoders and filters dynamically.
-keep class com.pedro.** { *; }
-dontwarn com.pedro.**
