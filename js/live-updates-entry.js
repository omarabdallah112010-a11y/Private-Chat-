import { Capacitor } from "@capacitor/core";
import { CapacitorUpdater } from "@capgo/capacitor-updater";

const REPOSITORY = "omarabdallah112010-a11y/Private-Chat-";
const RELEASE_API = "https://api.github.com/repos/" + REPOSITORY + "/releases/latest";
// The web bundle is served from the project's own GitHub Pages site, so an
// update costs nothing and needs no third-party service. The native plugin
// posts to updateUrl, and a static host cannot answer a POST, so the check is
// done here over plain GET and the plugin is only asked to download.
const BUNDLE_MANIFEST_URL = "https://omarabdallah112010-a11y.github.io/Private-Chat-/updates/updates.json";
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

// A downloaded bundle becomes current on the next launch, and the plugin rolls
// back unless the app confirms it started. Without this the update would be
// applied and then silently reverted.
async function confirmBundleStarted() {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await CapacitorUpdater.notifyAppReady();
  } catch (error) {
    console.info("Private Chat updater handshake skipped:", error?.message || "not available");
  }
}

async function checkSelfHostedBundle() {
  if (!Capacitor.isNativePlatform()) return;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    const current = await CapacitorUpdater.current();
    // A fresh install reports the builtin bundle, whose version name can be the
    // literal "builtin"; without the native version the first published update
    // would never look newer than what is running.
    let running = current?.bundle?.version;
    if (!running || running === "builtin") {
      const builtin = await CapacitorUpdater.getBuiltinVersion().catch(() => null);
      running = builtin?.version || running;
    }
    const response = await fetch(BUNDLE_MANIFEST_URL, { cache: "no-store", signal: controller.signal });
    if (!response.ok) return;
    const manifest = await response.json();
    if (!manifest || !manifest.url || !manifest.version || !manifest.checksum) return;
    if (!isNewer(manifest.version, running)) return;
    const bundle = await CapacitorUpdater.download({
      url: manifest.url,
      version: String(manifest.version),
      checksum: String(manifest.checksum)
    });
    if (bundle?.id) await CapacitorUpdater.next({ id: bundle.id });
  } catch (error) {
    // Offline, or the manifest is not published yet: startup must never break.
    console.info("Private Chat bundle check skipped:", error?.message || "network error");
  } finally {
    clearTimeout(timeout);
  }
}

window.addEventListener("privatechat:ready", () => {
  confirmBundleStarted()
    .then(() => checkSelfHostedBundle())
    .catch(() => {});
}, { once: true });
