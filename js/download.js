/**
 * Private Chat - Download Manager
 * يوجّه المستخدم إلى أحدث إصدار Android منشور رسميًا على GitHub.
 *
 * الرقم والروابط المكتوبة في الصفحة تفضل هي الـfallback: لو الطلب فشل أو
 * الجافاسكريبت مقفول، الصفحة بتشتغل بيهم عادي.
 */
document.addEventListener("DOMContentLoaded", () => {
    const downloadButton = document.querySelector("#app-download");
    const downloadStatus = document.querySelector("#download-status");

    if (!downloadButton) return;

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

    const REPO = "omarabdallah112010-a11y/Private-Chat-";
    const RELEASES_API = `https://api.github.com/repos/${REPO}/releases/latest`;
    const CACHE_KEY = "pc:latest-release";
    const CACHE_TTL = 60 * 60 * 1000; // ساعة
    const VERSION_PATTERN = /v\d+\.\d+\.\d+/g;
    const VERSION_TEST = /^v?\d+\.\d+\.\d+$/;

    const readCache = () => {
        try {
            const raw = sessionStorage.getItem(CACHE_KEY);
            if (!raw) return null;
            const cached = JSON.parse(raw);
            if (!cached || typeof cached.at !== "number") return null;
            if (Date.now() - cached.at > CACHE_TTL) return null;
            return cached;
        } catch (error) {
            return null;
        }
    };

    const writeCache = (release) => {
        try {
            sessionStorage.setItem(CACHE_KEY, JSON.stringify({ ...release, at: Date.now() }));
        } catch (error) {
            /* التخزين مقفول: مفيش مشكلة، الطلب هيتكرر في الزيارة الجاية */
        }
    };

    const safeVersion = (tag) => {
        if (typeof tag !== "string") return null;
        const trimmed = tag.trim();
        return VERSION_TEST.test(trimmed) ? trimmed : null;
    };

    const safeRepoUrl = (url) => {
        if (typeof url !== "string") return null;
        try {
            const parsed = new URL(url);
            if (parsed.protocol !== "https:" || parsed.hostname !== "github.com") return null;
            if (!parsed.pathname.startsWith(`/${REPO}`)) return null;
            return parsed.href;
        } catch (error) {
            return null;
        }
    };

    const applyRelease = (release) => {
        if (!release) return;
        const version = safeVersion(release.tag);
        if (!version) return;

        const apkUrl = safeRepoUrl(release.apk);
        if (apkUrl) downloadButton.href = apkUrl;

        const pageUrl = safeRepoUrl(release.page);
        if (pageUrl) {
            document.querySelectorAll('a[href*="/releases/tag/"]').forEach((link) => {
                link.href = pageUrl;
            });
        }

        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
            const node = walker.currentNode;
            if (!node.nodeValue || !node.nodeValue.includes("v")) continue;
            const updated = node.nodeValue.replace(VERSION_PATTERN, version);
            if (updated !== node.nodeValue) node.nodeValue = updated;
        }
    };

    const loadLatestRelease = async () => {
        const cached = readCache();
        if (cached) {
            applyRelease(cached);
            return;
        }
        try {
            const response = await fetch(RELEASES_API, {
                headers: { Accept: "application/vnd.github+json" }
            });
            if (!response.ok) return;
            const release = await response.json();
            const asset = (release.assets || []).find((item) => /\.apk$/i.test(item.name || ""));
            const data = {
                tag: release.tag_name,
                apk: asset ? asset.browser_download_url : null,
                page: release.html_url
            };
            applyRelease(data);
            if (safeVersion(data.tag)) writeCache(data);
        } catch (error) {
            /* فشل الطلب: الصفحة بتكمل بالرقم والروابط الثابتة */
        }
    };

    loadLatestRelease();
});
