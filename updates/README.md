# Self-hosted app updates

`npm run publish:update` writes the files here and they are served as plain
static files by the project's GitHub Pages site.

- `updates.json` — what the app checks on launch: `version`, `url`, `checksum`.
- `private-chat-<version>.zip` — the web bundle, with `index.html` at its root.
- `bundle.zip` — a copy of the newest zip at a stable name, for hand testing.

The app downloads a bundle only when the published `version` is newer than the
one it is running, and verifies the SHA-256 `checksum` before installing it.
