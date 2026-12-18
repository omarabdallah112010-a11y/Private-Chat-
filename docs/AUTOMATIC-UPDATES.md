# Private Chat automatic Android updates

Private Chat uses Capgo Live Updates with the Capacitor updater. This delivers compatible HTML, CSS, JavaScript, and web-asset changes to installed Android apps without publishing a new APK for every change.

## What is updated automatically

- Messenger screens and navigation.
- HTML, CSS, JavaScript, and static web assets.
- Pure JavaScript dependencies included in the generated web bundle.

A new signed Android APK is still required when changing native Android code, Capacitor native plugins, permissions, app identity, or native configuration. The first APK containing the updater is also required before existing installations can receive OTA bundles.

## One-time Capgo setup

1. Create a Capgo account at https://capgo.app/register.
2. Add an Android app with the app identifier `com.privatechat.app`.
3. Create or select the `production` channel and enable Android production devices.
4. Create a Capgo API key for CI uploads.
5. In GitHub, open **Settings → Secrets and variables → Actions** and add a repository secret named `CAPGO_TOKEN`. Paste the API key directly into GitHub's secret field. Never commit it or send it in chat.

The repository workflow `.github/workflows/publish-live-update.yml` builds the native web bundle and uploads it to the `production` channel whenever supported app files change on `main`. If the secret is not configured yet, the build completes but publishing is skipped with a warning.

## Device behavior and safety

- The app checks for updates when it comes to the foreground and periodically while open.
- Updates download in the background and apply when the app moves to the background.
- A failed update is automatically rolled back if the app does not report successful initialization within the configured 20-second readiness window.
- The previous bundle is retained to support recovery.
- OTA updates do not replace the need for a native APK when native Android changes are made.

## First release

After adding the Capgo app and `CAPGO_TOKEN`, build and install one signed release APK that includes the updater. That is a one-time native setup for existing users; subsequent compatible UI and JavaScript changes can be delivered through Capgo.
