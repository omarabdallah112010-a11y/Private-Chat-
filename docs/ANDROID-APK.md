# Private Chat Android APK

## Build architecture

The project uses Capacitor 8 to package the messenger interface from `app.html` into an Android WebView. The preparation script copies the app assets into `www` and makes the messenger the Android launch page.

The Android package includes Capgo's Capacitor updater. Compatible web-layer changes are delivered as live updates; native Android changes still require a signed APK.

## Automatic live updates

See [AUTOMATIC-UPDATES.md](AUTOMATIC-UPDATES.md) for Capgo account setup, the required GitHub secret, deployment workflow, and update limitations.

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

## Native release policy

A signed APK is built only for an explicit tagged/manual release. Ordinary source pushes build a debug artifact and publish a Capgo live update when the Capgo token is configured; they do not publish a new signed APK each time.

The app package ID is `com.privatechat.app`. Keep the existing release signing key and application ID unchanged when producing future updates.
