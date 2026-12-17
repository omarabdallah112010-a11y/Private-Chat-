
/**
 * Private Chat - Download Manager
 * إدارة حالة تحميل التطبيق وروابط الإصدارات الرسمية.
 */

document.addEventListener("DOMContentLoaded", () => {
    const downloadButton = document.querySelector("#app-download");
    const downloadStatus = document.querySelector("#download-status");

    if (!downloadButton) return;

    // بيانات الإصدار الرسمي.
    // لا يتم تفعيل التحميل قبل توفير رابط حقيقي.
    const APP_RELEASE = {
        available: false,
        version: null,
        url: null
    };

    function isValidDownloadUrl(url) {
        if (typeof url !== "string" || !url.trim()) {
            return false;
        }

        try {
            const parsedUrl = new URL(url);

            return (
                parsedUrl.protocol === "https:" &&
                parsedUrl.hostname.length > 0
            );
        } catch {
            return false;
        }
    }

    function updateDownloadState() {
        const canDownload =
            APP_RELEASE.available === true &&
            typeof APP_RELEASE.version === "string" &&
            APP_RELEASE.version.trim().length > 0 &&
            isValidDownloadUrl(APP_RELEASE.url);

        if (!canDownload) {
            downloadButton.disabled = true;
            downloadButton.textContent = "التحميل غير متاح حاليًا";

            if (downloadStatus) {
                downloadStatus.textContent =
                    "التطبيق لا يزال قيد التطوير.";
            }

            return;
        }

        downloadButton.disabled = false;
        downloadButton.textContent = "تحميل التطبيق";

        if (downloadStatus) {
            downloadStatus.textContent =
                `الإصدار المتاح: ${APP_RELEASE.version}`;
        }

        downloadButton.addEventListener("click", () => {
            if (downloadButton.disabled) return;

            window.location.assign(APP_RELEASE.url);
        }, { once: true });
    }

    updateDownloadState();
});
