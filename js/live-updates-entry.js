import { Capacitor } from "@capacitor/core";
import { CapacitorUpdater } from "@capgo/capacitor-updater";

// The web bundle is served from the project's own GitHub Pages site, so an
// update costs nothing and needs no third-party service. The native plugin
// posts to updateUrl, and a static host cannot answer a POST, so the check is
// done here over plain GET and the plugin is only asked to download.
const BUNDLE_MANIFEST_URL = "https://omarabdallah112010-a11y.github.io/Private-Chat-/updates/updates.json";

function parseVersion(value) {
  // The installed app reports a two-part version ("1.0"), and a version that
  // cannot be parsed used to make every comparison quietly give up.
  const match = String(value || "").trim().replace(/^v/i, "").match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+]([0-9A-Za-z.-]+))?$/);
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2] || 0), patch: Number(match[3] || 0), suffix: match[4] || "" };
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



// A downloaded bundle becomes current on the next launch, and the plugin rolls
// it back unless the app confirms it started. That confirmation goes out as soon
// as this script runs, before anything else in the app: waiting for the app's own
// initialization put a network session restore ahead of it, and a cold start
// slower than the plugin's timeout threw away an update that was fine.
async function confirmBundleStarted() {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await CapacitorUpdater.notifyAppReady();
  } catch (error) {
    console.info("Private Chat updater handshake skipped:", error?.message || "not available");
  }
}

// The menu shows this, so a bundle that did or did not apply is visible on the
// device instead of only in a log.
let runningVersion = "";
function announceVersion(version) {
  if (!version) return;
  runningVersion = version;
  window.__pcRunningVersion = version;
  window.dispatchEvent(new CustomEvent("privatechat:version", { detail: { version } }));
}

async function currentVersion() {
  const current = await CapacitorUpdater.current();
  // A fresh install reports the builtin bundle, whose version name can be the
  // literal "builtin"; without the native version the first published update
  // would never look newer than what is running.
  let running = current?.bundle?.version;
  if (!running || running === "builtin") {
    const builtin = await CapacitorUpdater.getBuiltinVersion().catch(() => null);
    running = builtin?.version || "0.0.0";
  }
  return running;
}

async function checkSelfHostedBundle() {
  if (!Capacitor.isNativePlatform()) return;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    const running = await currentVersion();
    announceVersion(running);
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
    if (!bundle || !bundle.id) {
      // A download that returns nothing is a failed update, not a quiet no-op.
      console.warn("Private Chat update " + manifest.version + " downloaded without a bundle id; not scheduled.");
      return;
    }
    await CapacitorUpdater.next({ id: bundle.id });
    console.info("Private Chat update " + manifest.version + " is downloaded and applies on the next launch.");
  } catch (error) {
    // Offline, or the manifest is not published yet: startup must never break,
    // but a failed update must be visible in the device log instead of silent.
    console.warn("Private Chat bundle check failed:", error?.message || "network error");
  } finally {
    clearTimeout(timeout);
  }
}

// The handshake is the one thing that cannot wait for anything: the plugin is
// already counting the seconds until it decides the bundle never started.
void confirmBundleStarted();

// The check itself runs on the page rather than on the app's readiness, so a
// launch whose own initialization fails still looks for an update.
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => { checkSelfHostedBundle().catch(() => {}); }, { once: true });
} else {
  checkSelfHostedBundle().catch(() => {});
}

// app.js registers its version listener while it loads, which can be after the
// check above has already answered, so the answer is repeated once the app says
// it is ready.
window.addEventListener("privatechat:ready", () => announceVersion(runningVersion), { once: true });
