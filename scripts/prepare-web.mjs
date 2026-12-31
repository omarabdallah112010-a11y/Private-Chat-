import { cp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { build, transform } from 'esbuild';

const root = process.cwd();
const output = resolve(root, 'www');
const files = ['index.html', 'app.html', 'styles.css', 'script.js', 'robots.txt', 'sitemap.xml'];
const folders = ['css', 'js', 'pages', 'assets'];

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const file of files) {
  if (existsSync(resolve(root, file))) await cp(resolve(root, file), resolve(output, file), { recursive: true });
}
for (const folder of folders) {
  if (existsSync(resolve(root, folder))) await cp(resolve(root, folder), resolve(output, folder), { recursive: true });
}

await cp(resolve(root, 'app.html'), resolve(output, 'index.html'));

// The app script and its stylesheet are what every launch pays for, and the
// bundle ships them as written. Minifying them here keeps the source readable
// and cuts what the phone has to download and parse.
for (const [file, loader] of [['js/app.js', 'js'], ['css/app.css', 'css']]) {
  const path = resolve(output, file);
  const source = await readFile(path, 'utf8');
  const result = await transform(source, { loader, minify: true, target: ['es2020'], legalComments: 'none' });
  await writeFile(path, result.code, 'utf8');
}

const packageInfo = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const appVersion = process.env.PC_APP_VERSION || packageInfo.version;
if (!/^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(appVersion)) {
  throw new Error('Invalid PC_APP_VERSION: ' + appVersion);
}
await writeFile(
  resolve(output, 'js/app-build-info.js'),
  'window.PRIVATE_CHAT_BUILD_VERSION = ' + JSON.stringify(appVersion.replace(/^v/, '')) + ';\n',
  'utf8'
);

// The updater compares what it downloads against the version this build is.
// Left as a constant it said 1.0.0 forever, so an install of a newer APK still
// believed an older bundle was an update and applied it over newer code.
const stampedVersion = appVersion.replace(/^v/, '');
const configPath = resolve(root, 'capacitor.config.json');
const config = JSON.parse(await readFile(configPath, 'utf8'));
config.plugins = config.plugins || {};
config.plugins.CapacitorUpdater = config.plugins.CapacitorUpdater || {};
if (config.plugins.CapacitorUpdater.version !== stampedVersion) {
  config.plugins.CapacitorUpdater.version = stampedVersion;
  await writeFile(configPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
  console.log('Updater built-in version stamped: ' + stampedVersion);
}

await build({
  entryPoints: [resolve(root, 'js/live-updates-entry.js')],
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: ['es2020'],
  minify: true,
  outfile: resolve(output, 'js/live-updates.bundle.js')
});

for (const file of ['index.html', 'app.html']) {
  const path = resolve(output, file);
  if (!existsSync(path)) continue;
  let html = await readFile(path, 'utf8');
  const versionScript = '<script src="js/app-build-info.js" defer></script>';
  const updaterScript = '<script src="js/live-updates.bundle.js" defer></script>';
  const appScriptPattern = /(<script\s+src=["']js\/app\.js(?:\?[^"']*)?["']\s+defer><\/script>)/;

  if (!html.includes(versionScript) && !html.includes(updaterScript)) {
    if (!appScriptPattern.test(html)) {
      throw new Error('Could not find js/app.js script tag in ' + file);
    }
    html = html.replace(
      appScriptPattern,
      '$1\n  ' + versionScript + '\n  ' + updaterScript
    );
    await writeFile(path, html, 'utf8');
  }
}

console.log('Private Chat native web assets and release-version metadata prepared in ./www');
