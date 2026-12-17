import { cp, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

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
// Android launches the actual messenger UI instead of the marketing landing page.\nawait cp(resolve(root, 'app.html'), resolve(output, 'index.html'));\nconsole.log('Private Chat messenger assets prepared in ./www');
