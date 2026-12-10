# R8 keep rules for the clip-stitcher plugin. Applied to the app automatically
# (consumerProguardFiles), so they survive `npx cap add android` on every build.
# Media3 ships its own consumer rules.
-keep class app.loggerhead.clipstitcher.** { *; }
