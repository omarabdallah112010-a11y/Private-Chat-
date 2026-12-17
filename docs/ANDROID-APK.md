# Private Chat Android APK

## Current scope
This build wraps the existing Private Chat website in an Android WebView using Capacitor 8. It is an installable Android package for preview/testing; it is not yet the full native messaging product. The current website is still a project landing page, not a working chat client.

## Build from GitHub Actions
1. Open the repository on GitHub and select the `feature/private-chat-ai-foundation` branch.
2. Open the Actions tab.
3. Select `Build Private Chat Android APK`.
4. Choose `Run workflow` and run it on the development branch.
5. Open the completed workflow run and download the `Private-Chat-debug-APK` artifact.
6. Extract the ZIP and install `app-debug.apk` on an Android device for testing.

The workflow also runs automatically when relevant website or Android build configuration files change on the development branch.

## Build locally
Requires Node.js 22+, Android Studio/SDK, and Java 21.

```bash
npm install
npm run build:web
npx cap add android
npx cap sync android
cd android
./gradlew assembleDebug
```

## Release notes
- The workflow creates a debug-signed APK for testing, not a Play Store release.
- A production release needs a securely managed signing key and a signed release build. Never commit keystore files or passwords.
- The app package ID is `com.privatechat.app`.
- The app bundles the current website assets; it does not yet implement messaging, accounts, calls, notifications, or end-to-end encryption.
