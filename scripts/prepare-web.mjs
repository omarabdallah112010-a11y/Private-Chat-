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

// Bundle Capgo's native updater bridge for the Capacitor WebView.
await build({
  entryPoints: [resolve(root, 'js/live-updates-entry.js')],
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: ['es2020'],
  minify: true,
  outfile: resolve(output, 'js/live-updates.bundle.js')
});

// Inject the OTA bridge only into the native app bundle, not the public website.
for (const file of ['index.html', 'app.html']) {
  const path = resolve(output, file);
  if (!existsSync(path)) continue;
  let html = await readFile(path, 'utf8');
  const appScript = '<script src="js/app.js" defer></script>';
  const updaterScript = '<script src="js/live-updates.bundle.js" defer></script>';
  if (html.includes(appScript) && !html.includes(updaterScript)) {
    html = html.replace(appScript, appScript + '\n  ' + updaterScript);
    await writeFile(path, html, 'utf8');
  }
}
console.log('Private Chat web assets and native OTA updater prepared in ./www');
