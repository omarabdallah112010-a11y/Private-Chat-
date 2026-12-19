import { Capacitor } from "@capacitor/core";
import { CapacitorUpdater } from "@capgo/capacitor-updater";

let updatePromptShown = false;

// The main app dispatches this event only after its startup flow completes.
window.addEventListener("privatechat:ready", async () => {
  if (!Capacitor.isNativePlatform()) return;

  try {
    await CapacitorUpdater.addListener("updateAvailable", async (event) => {
      if (updatePromptShown || !event?.bundle?.id) return;
      updatePromptShown = true;

      const accepted = window.confirm(
        "يتوفر تحديث جديد لتطبيق Private Chat.\nهل تريد تثبيته الآن؟"
      );

      if (!accepted) {
        updatePromptShown = false;
        return;
      }

      try {
        await CapacitorUpdater.set({ id: event.bundle.id });
        await CapacitorUpdater.reload();
      } catch (error) {
        updatePromptShown = false;
        console.warn("Private Chat update installation failed:", error);
        window.alert("تعذر تثبيت التحديث الآن. حاول مرة أخرى لاحقًا.");
      }
    });

    await CapacitorUpdater.notifyAppReady();
  } catch (error) {
    // OTA must never prevent the messenger from opening.
    console.warn("Private Chat live-update readiness signal failed:", error);
  }
});
