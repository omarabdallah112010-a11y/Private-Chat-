/**
 * Private Chat - Download links
 *
 * The page does not follow GitHub's "latest" release. It follows the pin in
 * js/release-pin.js, which is bumped only after a build has been verified
 * inside its own APK (see docs/release-promotion.md). That way a build nobody
 * has checked can be published without ever becoming the file a visitor gets.
 */
document.addEventListener("DOMContentLoaded", () => {
    const downloadButton = document.querySelector("#app-download");
    const downloadStatus = document.querySelector("#download-status");
    const tag = typeof window.PC_RELEASE_TAG === "string" ? window.PC_RELEASE_TAG.trim() : "";

    if (!downloadButton) return;

    downloadButton.removeAttribute("disabled");
    downloadButton.setAttribute("aria-disabled", "false");
    downloadButton.textContent = "تحميل تطبيق Android (APK)";

    if (!/^v\d+\.\d+\.\d+$/.test(tag)) return; // no valid pin: leave the static links alone

    const REPO = "https://github.com/omarabdallah112010-a11y/Private-Chat-";
    const apkUrl = REPO + "/releases/download/" + tag + "/Private-Chat.apk";
    const pageUrl = REPO + "/releases/tag/" + tag;

    downloadButton.href = apkUrl;
    document.querySelectorAll("[data-release]").forEach((link) => {
        link.href = link.getAttribute("data-release") === "apk" ? apkUrl : pageUrl;
    });
    document.querySelectorAll("[data-release-version]").forEach((el) => {
        el.textContent = tag;
    });

    if (downloadStatus) {
        const statusDot = downloadStatus.querySelector(".status-dot");
        const label = " الإصدار " + tag + " هو المتاح للتنزيل.";
        if (statusDot) {
            downloadStatus.replaceChildren(statusDot, document.createTextNode(label));
        } else {
            downloadStatus.textContent = label;
        }
    }
});
