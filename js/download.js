
/**
 * Private Chat - Download Manager
 * إدارة حالة تحميل التطبيق وروابط الإصدارات الرسمية.
 */

document.addEventListener("DOMContentLoaded", () => {
    const downloadButton = document.querySelector("#app-download");
    const downloadStatus = document.querySelector("#download-status");

    // لا توجد نسخة رسمية متاحة حاليًا.
    const APP_RELEASE = {
        available: false,
        version: null,
        url: null
    };

    if (!downloadButton) return;

    function updateDownloadState() {
        if (APP_RELEASE.available && APP_RELEASE.url) {
            downloadButton.disabled = false;
            downloadButton.textContent = "تحميل التطبيق";

            downloadButton.addEventListener("click", () => {
                window.location.assign(APP_RELEASE.url);
            });

            if (downloadStatus) {
                downloadStatus.textContent =
                    `الإصدار المتاح: ${APP_RELEASE.version}`;
            }
        } else {
            downloadButton.disabled = true;
            downloadButton.textContent = "التحميل غير متاح حاليًا";

            if (downloadStatus) {
                downloadStatus.textContent =
                    "التطبيق لا يزال قيد التطوير.";
            }
        }
    }

    updateDownloadState();
});
