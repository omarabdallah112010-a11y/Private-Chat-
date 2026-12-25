#!/usr/bin/env node
// Publish a web-bundle update to the project's own GitHub Pages site.
//
//   npm run publish:update            # uses the version in package.json
//   PC_APP_VERSION=1.4.2 npm run publish:update
//
// What it does: builds www/ exactly like the app build does, zips it the way the
// updater expects (index.html at the archive root), hashes the zip with SHA-256,
// and writes updates/updates.json. Commit the updates/ folder and Pages serves
// it; the app checks that file on launch and downloads the zip when the version
// is newer than the bundle it is running.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile, copyFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { deflateRawSync, crc32 } from "node:zlib";

const root = process.cwd();
const webDir = resolve(root, "www");
const updatesDir = resolve(root, "updates");
const manifestPath = resolve(updatesDir, "updates.json");
const SITE_BASE = (process.env.PC_UPDATES_BASE || "https://omarabdallah112010-a11y.github.io/Private-Chat-/updates").replace(/\/+$/, "");

function fail(message) {
  console.error("publish-update: " + message);
  process.exit(1);
}

async function buildWeb() {
  const result = spawnSync("npm", ["run", "build:web"], { stdio: "inherit" });
  if (result.status !== 0) fail("npm run build:web failed");
  if (!existsSync(join(webDir, "index.html"))) fail("build did not produce www/index.html");
}

async function collect(dir, base = dir, files = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await collect(full, base, files);
    else if (entry.isFile()) files.push(relative(base, full).split(sep).join("/"));
  }
  return files;
}

// A plain ZIP archive with every entry stored relative to www/, so index.html
// sits at the root of the bundle. Written here instead of shelling out to `zip`
// so publishing works on any machine without extra tooling.
function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() / 2) & 0x1f);
  const dosDate = (((now.getFullYear() - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, "utf8");
    const raw = entry.data;
    const compressed = deflateRawSync(raw, { level: 9 });
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBytes, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);

    offset += local.length + nameBytes.length + compressed.length;
  }

  const centralSize = centrals.reduce((sum, chunk) => sum + chunk.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, ...centrals, end]);
}

async function main() {
  await buildWeb();

  const packageInfo = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
  const version = String(process.env.PC_APP_VERSION || packageInfo.version || "").replace(/^v/, "");
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
    fail("version must be semver, got: " + version);
  }

  await mkdir(updatesDir, { recursive: true });
  if (existsSync(manifestPath)) {
    try {
      const previous = JSON.parse(await readFile(manifestPath, "utf8"));
      if (previous?.version && !isGreater(version, previous.version)) {
        fail("version " + version + " is not newer than the published " + previous.version +
             " — bump package.json or set PC_APP_VERSION");
      }
    } catch (error) {
      if (error?.code !== "ENOENT") console.warn("publish-update: could not read the previous manifest: " + error.message);
    }
  }

  const names = await collect(webDir);
  if (!names.includes("index.html")) fail("www/index.html is missing, the bundle would not boot");
  const entries = [];
  for (const name of names) entries.push({ name, data: await readFile(join(webDir, name)) });
  const zip = buildZip(entries);

  const fileName = "private-chat-" + version + ".zip";
  const zipPath = resolve(updatesDir, fileName);
  await writeFile(zipPath, zip);
  await copyFile(zipPath, resolve(updatesDir, "bundle.zip"));

  const checksum = createHash("sha256").update(zip).digest("hex");
  const manifest = {
    version,
    url: SITE_BASE + "/" + fileName,
    checksum
  };
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

  const size = (await stat(zipPath)).size;
  console.log("");
  console.log("Published bundle " + version);
  console.log("  files     : " + entries.length);
  console.log("  zip       : updates/" + fileName + " (" + size + " bytes)");
  console.log("  stable    : updates/bundle.zip");
  console.log("  checksum  : " + checksum + " (sha256 of the zip)");
  console.log("  manifest  : updates/updates.json");
  console.log("  download  : " + manifest.url);
  console.log("");
  console.log("Next: commit updates/ and push. The app picks it up on the next launch.");
}

function isGreater(candidate, current) {
  const a = parse(candidate);
  const b = parse(current);
  if (!a || !b) return true;
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) return a[key] > b[key];
  }
  return false;
}

function parse(value) {
  const match = String(value || "").replace(/^v/, "").match(/^(\d+)\.(\d+)\.(\d+)/);
  return match ? { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) } : null;
}

main().catch((error) => fail(error?.stack || String(error)));
