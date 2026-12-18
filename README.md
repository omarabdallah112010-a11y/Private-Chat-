# Private Chat

مشروع تطبيق مراسلة بواجهة عربية وتصميم Aqua Blue مع الأبيض، مع واجهة ويب قابلة للتغليف كتطبيق Android باستخدام Capacitor.

## الحالة الحالية

- واجهة المراسلة موجودة في `app.html`.
- واجهة الموقع التعريفية في `index.html`.
- Cloudflare Worker API موجود في `worker/src/index.js`.
- مخططات قاعدة D1 موجودة في `worker/migrations/` (سبعة ملفات).
- فحص JavaScript وترحيلات SQLite وبناء APK تجريبي تعمل عبر GitHub Actions.
- نجح بناء **Debug APK** في CI لإصدار سابق؛ يجب أن ينجح بناء كل تعديل جديد قبل اعتماده. هذا ليس إصدارًا نهائيًا موقّعًا.
- يجب إعداد Cloudflare D1 وWorker والأسرار وربط عنوان API قبل استخدام الحسابات والمحادثات فعليًا.

## تشغيل واجهة التطبيق

افتح `app.html` من الموقع، ثم أدخل عنوان Cloudflare Worker المنشور في خانة Worker URL. لا يمكن تسجيل الحسابات قبل إعداد الخادم وقاعدة البيانات.

## مستندات المشروع

- [خطة التطوير والحالة](docs/PRODUCT-ROADMAP.md)
- [خط الأساس الأمني وحدود التشفير](docs/SECURITY-BASELINE.md)
- [إعداد APK لنظام Android](docs/ANDROID-APK.md)
- [خطوات نشر Cloudflare يدويًا](docs/CLOUDFLARE-DEPLOYMENT.md)
- [النشر الآلي من GitHub Actions](docs/GITHUB-ACTIONS-DEPLOYMENT.md)
- [توثيق Worker API](worker/README.md)

## تنبيه أمني

التشفير الحالي تنفيذ أولي غير مراجع مستقلًا، ولا يوجد حتى الآن استرداد آمن لمفاتيح التشفير أو ربط أجهزة. لا تستخدم التطبيق لمعلومات حساسة أو محادثات حقيقية قبل النشر والاختبارات والمراجعة الأمنية.
