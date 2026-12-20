/**
 * Private Chat - Download Manager
 * يوجّه المستخدم إلى أحدث إصدار Android منشور رسميًا على GitHub.
 */
document.addEventListener("DOMContentLoaded", () => {
    const downloadButton = document.querySelector("#app-download");
    const downloadStatus = document.querySelector("#download-status");

    if (!downloadButton) return;

    const releaseUrl = "https://github.com/omarabdallah112010-a11y/Private-Chat-/releases/download/v1.1.328/Private-Chat.apk";

    downloadButton.href = releaseUrl;
    downloadButton.removeAttribute("disabled");
    downloadButton.setAttribute("aria-disabled", "false");
    downloadButton.textContent = "تحميل تطبيق Android (APK)";

    if (downloadStatus) {
        const statusDot = downloadStatus.querySelector(".status-dot");
        if (statusDot) {
            downloadStatus.replaceChildren(
                statusDot,
                document.createTextNode(" رابط التحميل يتصل بأحدث إصدار رسمي.")
            );
        } else {
            downloadStatus.textContent = "رابط التحميل يتصل بأحدث إصدار رسمي.";
        }
    }
});
