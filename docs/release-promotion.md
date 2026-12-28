# Promoting a build to the site

Every push to `main` publishes a signed release and a new tag (`v1.1.<run number>`),
and every release is downloadable by anyone who knows the tag. That is fine. What
must not happen is a **build nobody has checked** becoming the download the site
hands to a visitor.

So the site does not follow `releases/latest`. It follows a pin.

## Where the pin lives

`js/release-pin.js`, one line:

```js
window.PC_RELEASE_TAG = "v1.1.383";
```

Everything else is derived from it at load time: the download button, the
"release details" links, and the version text on the download page. The static
`href`s in the HTML point at the general releases page, so a visitor with
JavaScript disabled still reaches a working page and never gets a stale file.

The one place that does **not** follow the pin is the JSON-LD `downloadUrl` in
`index.html`, which points at `releases/latest`. It is search-engine metadata,
not a click target, and it cannot be version-pinned without a second place to
edit. If that ever becomes a rich result that hands out a file, pin it too.

## The rule

**A build is promoted only after it has been verified inside the built APK.**

Promotion is a separate, deliberate step, done after verification, never as part
of the merge that produced the build.

## Checklist before bumping the pin

Run against the APK downloaded from the release itself, not from a build log:

1. `AndroidManifest.xml` inside the APK declares every permission the release
   needs — currently `CAMERA`, `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`,
   `POST_NOTIFICATIONS`.
2. The bundled web assets are the build you think they are: check for strings
   that survive minification (element ids such as `call-switch`,
   `upload-progress`, `protect-switch`), not function names.
3. Any database migration in the release has been applied to production (the
   deploy workflow log shows `migrations apply` and the migration file name).
4. The worker serving production reports the expected plain-text vars. Secrets
   and vars are separate: a `wrangler secret put` can roll plain-text vars back
   to an older version, so re-read them after any secret change.
5. The app opens and signs in on a device, or the person who will install it has
   done so.

If any of those fail, the pin stays where it is and the build is not promoted.

## How to promote

1. Change the one line in `js/release-pin.js` to the new tag, and the same
   version in the no-JavaScript fallback text in `pages/download.html`
   (`<span data-release-version>`), so a visitor without JavaScript is not
   told an older version than the one the button hands out.
2. Commit it alone: `Site: pin downloads to v1.1.<n>`.
3. Push, wait for Pages, then confirm the live page's button href resolves to the
   new tag — follow the redirect, do not just read the HTML.

## Rolling back

Point the pin back at the previous tag and push. The old release still exists, so
this takes effect on the next Pages build and needs nothing else.
