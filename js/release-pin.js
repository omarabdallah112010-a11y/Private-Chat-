// RELEASE PIN — the only line to change when promoting a build to the site.
//
// Bumped only after the build has been verified inside its own APK, never on
// merge. See docs/release-promotion.md for the checklist that has to pass first.
//
// Every download link on the site reads this value: the APK button, the
// "release details" links, and the version text on the download page.
window.PC_RELEASE_TAG = "v1.1.389";

(function () {
  const tag = window.PC_RELEASE_TAG;
  if (!tag) return;
  const repo = "https://github.com/omarabdallah112010-a11y/Private-Chat-";
  const links = {
    apk: repo + "/releases/download/" + tag + "/Private-Chat.apk",
    page: repo + "/releases/tag/" + tag
  };
  for (const el of document.querySelectorAll("[data-release]")) {
    const target = links[el.getAttribute("data-release")];
    if (target) el.setAttribute("href", target);
  }
  for (const el of document.querySelectorAll("[data-release-version]")) {
    el.textContent = tag;
  }
})();
