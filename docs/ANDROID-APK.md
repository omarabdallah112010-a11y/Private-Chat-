# Private Chat Android APK

## حالة التجهيز — ٢٤ ديسمبر ٢٠٢٦

كل ما يمكن تجهيزه من غير تشغيل GitHub Actions جاهز على فرع `design/app-ui-refresh`:

- أيقونة التطبيق الجديدة تُولَّد من `design/icon-original.png` بنسبة ٦٦٪ لكل الكثافات (تقليدي + adaptive)، وخطوة الـworkflow الخاصة بها تعمل.
- `scripts/prepare-web.mjs` ينسخ `assets` كاملة (منها `assets/emoji` والحالة) إلى `www`، و`capacitor.config.json` يشير إلى `www` بمعرّف `com.privatechat.app`.
- فحوصات محلية مطابقة لخطوات الـworkflow نجحت: صحة صياغة كل ملفات JS، و١٣٩ عنصر DOM مستخدم في `js/app.js` موجود في `app.html` بلا تكرار، وتطبيق الميجريشنز الـ١٧ على SQLite مع تفعيل المفاتيح الأجنبية (بما فيها cascade جداول الحالات).
- مسار `design/**` أُضيف إلى مشغّلات الـworkflow حتى لا تُهمَل تغييرات الأيقونة.

**الخطوة الوحيدة المحتاجة تفويض صاحب المشروع:** تشغيل الـworkflow «Build Private Chat Android APK» من تبويب Actions (workflow_dispatch) لإنتاج `Private-Chat-debug-APK`. لا شيء غير ذلك يتبقى من ناحية الكود.

**قبل ذلك يجب نشر الـWorker:** النسخة المنشورة حاليًا قديمة وترجع `404 NOT_FOUND` على `/v1/statuses` و`/v1/calls/incoming` و`/v1/push/devices`، أي أن المكالمات والحالات والإشعارات لن تعمل داخل الـAPK قبل نشر الـWorker وتطبيق الميجريشنز 0014–0017.

**للنسخة الموقّعة (release):** تحتاج أسرار المستودع `ANDROID_KEYSTORE_BASE64` و`ANDROID_KEYSTORE_PASSWORD` و`ANDROID_KEY_ALIAS` و`ANDROID_KEY_PASSWORD`، مع الحفاظ على نفس مفتاح التوقيع ومعرّف الحزمة.

**غير قابل للتحقق من بيئة التطوير هذه:** بناء Gradle نفسه، و`npx cap sync`، وسلوك الإشعارات والمكالمة على جهاز حقيقي، وتوصيل TURN.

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
