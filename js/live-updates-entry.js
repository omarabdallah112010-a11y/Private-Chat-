import { Capacitor } from "@capacitor/core";

const REPOSITORY = "omarabdallah112010-a11y/Private-Chat-";
const RELEASE_API = "https://api.github.com/repos/" + REPOSITORY + "/releases/latest";
let promptShown = false;

function parseVersion(value) {
  const match = String(value || "").trim().replace(/^v/i, "").match(/^(\d+)\.(\d+)\.(\d+)(?:[-+]([0-9A-Za-z.-]+))?$/);
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), suffix: match[4] || "" };
}

function isNewer(latest, current) {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) return a[key] > b[key];
  }
  // A stable release is newer than a prerelease with the same numeric version.
  return !a.suffix && Boolean(b.suffix);
}

function showUpdateDialog(version, downloadUrl) {
  if (promptShown || document.getElementById("pc-update-dialog")) return;
  promptShown = true;

  const dialog = document.createElement("dialog");
  dialog.id = "pc-update-dialog";
  dialog.setAttribute("aria-labelledby", "pc-update-title");
  dialog.style.cssText = "width:min(90vw,390px);border:0;border-radius:18px;padding:24px;color:#17383d;background:#fff;box-shadow:0 18px 60px #0005;text-align:right";
  const title = document.createElement("h2");
  title.id = "pc-update-title";
  title.textContent = "يتوفر تحديث جديد لـ Private Chat";
  const detail = document.createElement("p");
  detail.textContent = "الإصدار الجديد: " + version;
  const note = document.createElement("p");
  note.textContent = "حمّل ملف التحديث وثبّته للحفاظ على أحدث نسخة.";
  const actions = document.createElement("div");
  actions.style.cssText = "display:flex;gap:10px;justify-content:flex-start;margin-top:20px";
  const download = document.createElement("button");
  download.type = "button";
  download.textContent = "تحميل التحديث";
  download.style.cssText = "border:0;border-radius:10px;padding:12px 16px;background:#078b98;color:#fff;font-weight:700";
  download.addEventListener("click", () => {
    // _system asks Capacitor's WebView to open the APK URL outside the app.
    const opened = window.open(downloadUrl, "_system");
    if (!opened) window.location.href = downloadUrl;
    dialog.close();
  });
  const later = document.createElement("button");
  later.type = "button";
  later.textContent = "لاحقًا";
  later.style.cssText = "border:1px solid #cbd5d7;border-radius:10px;padding:12px 16px;background:#fff;color:#17383d";
  later.addEventListener("click", () => dialog.close());
  actions.append(download, later);
  dialog.append(title, detail, note, actions);
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  document.body.append(dialog);
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.setAttribute("open", "");
}

async function checkForUpdate() {
  if (!Capacitor.isNativePlatform() || promptShown) return;
  const currentVersion = window.PRIVATE_CHAT_BUILD_VERSION;
  if (!currentVersion) return;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    const response = await fetch(RELEASE_API, {
      headers: { Accept: "application/vnd.github+json" },
      cache: "no-store",
      signal: controller.signal
    });
    if (!response.ok) return;
    const release = await response.json();
    if (!release || release.draft || release.prerelease || !isNewer(release.tag_name, currentVersion)) return;
    const apk = Array.isArray(release.assets)
      ? release.assets.find((asset) => asset.name === "Private-Chat.apk" && asset.browser_download_url)
      : null;
    if (!apk) return;
    showUpdateDialog(release.tag_name, apk.browser_download_url);
  } catch (error) {
    // Offline or GitHub unavailable: never interrupt app startup.
    console.info("Private Chat update check skipped:", error?.name || "network error");
  } finally {
    clearTimeout(timeout);
  }
}

window.addEventListener("privatechat:ready", () => {
  checkForUpdate().catch(() => {});
}, { once: true });
