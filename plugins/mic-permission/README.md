# @privatechat/mic-permission

A tiny local Capacitor plugin, kept in the repo on purpose.

The Android project is generated at build time by `npx cap add android`, so the
generated `AndroidManifest.xml` only carries Capacitor's defaults and there is
no checked-in manifest to edit. A library module's manifest is merged into the
app manifest by Gradle, so this plugin is how the microphone permission reaches
the APK without the build workflow touching the generated project.

- `RECORD_AUDIO` is what `getUserMedia({audio:true})` needs. Without it the
  WebView rejects every call with `NotAllowedError`, which the app shows as
  "الميكروفون مقفول".
- `MODIFY_AUDIO_SETTINGS` lets call audio route correctly.
- `MicPermission.openSettings()` opens this app's system settings page, so a
  denied permission is not a dead end.

Capacitor's bridge asks Android for the runtime permission the first time the
WebView requests audio capture, once the permission is declared here.
