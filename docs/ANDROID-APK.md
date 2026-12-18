# Private Chat Android APK

## Current build

The project uses Capacitor 8 to package the messenger interface from `app.html` into an Android WebView. The preparation script copies the app assets into `www` and makes the messenger the Android launch page. The release workflow is configured to produce both a signed APK for direct installation and a signed AAB for Google Play, subject to a successful release run.

GitHub Actions has successfully completed the **Build installable debug APK** job. The output is a debug-signed APK for preview and testing. It is not a production-signed release.

## Download the latest debug APK

1. Open the repository's **Actions** tab.
2. Select the latest successful **Build Private Chat Android APK** run.
3. Open the run's **Artifacts** section.
4. Download `Private-Chat-debug-APK`, extract the ZIP, and install `app-debug.apk` for testing.

The artifact is temporary and follows the workflow retention period. A new successful run creates a fresh artifact.

## Build locally

Requirements: Node.js 22+, Java 21, Android SDK.

```bash
npm install
npm run build:web
npx cap add android
npx cap sync android
cd android
./gradlew assembleDebug
```

## Before public release

- Deploy and configure the Cloudflare Worker and D1 database.
- Configure the production API URL and test account flows against the live service.
- Test installation, app lifecycle, navigation, keyboard behavior, and supported Android versions.
- Create a protected Android release signing key outside GitHub source files.
- Configure signing through protected CI secrets or a secure release environment.
- Build and verify a signed release APK and Android App Bundle (AAB), targeting API 36 or newer; do not distribute the debug APK as the public release.
- Complete privacy, security, and cryptographic reviews.

The app package ID is `com.privatechat.app`. A successful APK build proves packaging only; it does not prove that the backend is deployed or that the messaging system is ready for real private communications.
