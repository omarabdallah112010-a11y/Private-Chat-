import { Capacitor } from "@capacitor/core";
import { CapacitorUpdater } from "@capgo/capacitor-updater";

// The main app dispatches this event only after its startup flow completes.
window.addEventListener("privatechat:ready", async () => {
  if (!Capacitor.isNativePlatform()) return;

  try {
    await CapacitorUpdater.notifyAppReady();
  } catch (error) {
    // OTA must never prevent the messenger from opening.
    console.warn("Private Chat live-update readiness signal failed:", error);
  }
});
