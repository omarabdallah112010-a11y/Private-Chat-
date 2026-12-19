import { cp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';

const root = process.cwd();
const output = resolve(root, 'www');
const files = ['index.html', 'app.html', 'styles.css', 'script.js', 'robots.txt', 'sitemap.xml'];
const folders = ['css', 'js', 'pages'];

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const file of files) {
  if (existsSync(resolve(root, file))) await cp(resolve(root, file), resolve(output, file), { recursive: true });
}
for (const folder of folders) {
  if (existsSync(resolve(root, folder))) await cp(resolve(root, folder), resolve(output, folder), { recursive: true });
}

// Android launches the messenger UI instead of the marketing landing page.
await cp(resolve(root, 'app.html'), resolve(output, 'index.html'));

// Embed the exact version used to publish this Android build.
const packageInfo = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const appVersion = process.env.PC_APP_VERSION || packageInfo.version;
if (!/^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(appVersion)) {
  throw new Error('Invalid PC_APP_VERSION: ' + appVersion);
}
await writeFile(
  resolve(output, 'js/app-build-info.js'),
  'window.PRIVATE_CHAT_BUILD_VERSION = ' + JSON.stringify(appVersion.replace(/^v/, '')) + ';\\n',
  'utf8'
);

// Bundle the native startup update checker for the Capacitor WebView.
await build({
  entryPoints: [resolve(root, 'js/live-updates-entry.js')],
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: ['es2020'],
  minify: true,
  outfile: resolve(output, 'js/live-updates.bundle.js')
});

// Inject version metadata and the update checker only into the native app bundle.
for (const file of ['index.html', 'app.html']) {
  const path = resolve(output, file);
  if (!existsSync(path)) continue;
  let html = await readFile(path, 'utf8');
  const appScript = '<script src="js/app.js?v=20261219-updatecheck" defer></script>';
  const versionScript = '<script src="js/app-build-info.js" defer></script>';
  const updaterScript = '<script src="js/live-updates.bundle.js" defer></script>';
  const existingAppScript = '<script src="js/app.js?v=20261219-qa7" defer></script>';
  const appTag = html.includes(appScript) ? appScript : existingAppScript;
  if (html.includes(appTag)) {
    html = html.replace(appTag, appTag + '\\n  ' + versionScript + '\\n  ' + updaterScript);
    await writeFile(path, html, 'utf8');
  }
}
console.log('Private Chat native web assets and release-version metadata prepared in ./www');
