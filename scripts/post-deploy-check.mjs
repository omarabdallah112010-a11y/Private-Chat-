#!/usr/bin/env node
// Post-deploy checks for the Private Chat worker.
//
// Run this yourself after every deploy, before telling anyone the release is live:
//
//   node scripts/post-deploy-check.mjs
//   node scripts/post-deploy-check.mjs --base https://staging.example.workers.dev
//   node scripts/post-deploy-check.mjs --skip-migrations   (HTTP checks only)
//
// It answers three questions and nothing else:
//   1. Is the API ready?            GET /ready must return 200 with ok: true.
//   2. Is the new code deployed?    Every endpoint added since the release must
//                                   answer 401 (a signed-out caller) and never
//                                   404/405, which is what an undeployed route
//                                   looks like.
//   3. Did the migrations land?     The names in D1's d1_migrations table must
//                                   cover every file in worker/migrations/.
//
// Exit codes: 0 everything checked out, 1 a check failed, 2 a check could not
// be run (no wrangler, no network) - which is not the same as passing.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_BASE = "https://private-chat-api.omar-abdallah112010.workers.dev";
const DB_NAME = "private-chat-db";
const WRANGLER_CONFIG = "worker/wrangler.toml";
const TIMEOUT_MS = 15000;
const FAKE_ID = "11111111-1111-1111-1111-111111111111";

// Every route this release adds. A deployed worker answers 401 to a signed-out
// caller; a worker that never received the code answers 404, and that is the
// failure this list exists to catch.
const NEW_ENDPOINTS = [
  ["GET", "/v1/me/profile"],
  ["POST", "/v1/me/profile"],
  ["POST", "/v1/me/privacy"],
  ["GET", "/v1/calls"],
  ["GET", `/v1/conversations/${FAKE_ID}/members`],
  ["POST", `/v1/conversations/${FAKE_ID}/members`],
  ["DELETE", `/v1/conversations/${FAKE_ID}/members/12`],
  ["POST", `/v1/conversations/${FAKE_ID}/leave`],
  ["GET", `/v1/conversations/${FAKE_ID}/read-receipts`],
  ["POST", `/v1/conversations/${FAKE_ID}/messages/${FAKE_ID}/edit`],
  ["POST", `/v1/conversations/${FAKE_ID}/clear`],
  ["POST", `/v1/conversations/${FAKE_ID}/key-version`],
  ["GET", `/v1/conversations/${FAKE_ID}/key-version`],
  ["GET", `/v1/conversations/${FAKE_ID}/key-envelopes`],
  ["GET", "/v1/turn/credentials"],
  ["POST", `/v1/statuses/${FAKE_ID}/reply`],
  ["POST", `/v1/admin/conversations/${FAKE_ID}/messages/${FAKE_ID}/edits`]
];

const results = [];

function record(ok, name, detail, skipReason) {
  results.push({ ok, name, detail, skipReason });
  const label = ok === true ? "PASS" : ok === false ? "FAIL" : "SKIP";
  console.log(`${label}  ${name}${detail ? "  -> " + detail : ""}`);
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (!item.startsWith("--")) continue;
    const key = item.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) args[key] = true;
    else { args[key] = next; index += 1; }
  }
  return args;
}

async function request(base, method, path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal
    });
    let data = null;
    const text = await response.text();
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 200) }; }
    return { status: response.status, data };
  } finally {
    clearTimeout(timer);
  }
}

async function checkReady(base) {
  let response;
  try {
    response = await request(base, "GET", "/ready");
  } catch (error) {
    record(false, "GET /ready answers", String(error && error.message ? error.message : error));
    return;
  }
  record(response.status === 200, "GET /ready returns 200", `got ${response.status}`);
  record(Boolean(response.data && response.data.ok), "GET /ready reports ok: true", JSON.stringify(response.data));
  const checks = (response.data && response.data.checks) || {};
  record(checks.databaseConfigured === true, "/ready: the D1 binding is configured", JSON.stringify(checks.databaseConfigured));
  record(checks.databaseReachable === true, "/ready: the database answers", JSON.stringify(checks.databaseReachable));
  record(checks.authenticationConfigured === true, "/ready: the auth secret is set", JSON.stringify(checks.authenticationConfigured));
  if (checks.emailConfigured === false) {
    console.log("note  email is not configured on this deployment: signup needs manual verification codes");
  }
}

async function checkEndpoints(base) {
  for (const [method, path] of NEW_ENDPOINTS) {
    let response;
    try {
      response = await request(base, method, path, method === "GET" || method === "DELETE" ? undefined : {});
    } catch (error) {
      record(false, `${method} ${path} is deployed`, String(error && error.message ? error.message : error));
      continue;
    }
    const detail = `got ${response.status} ${response.data && response.data.error ? response.data.error : ""}`.trim();
    record(response.status === 401, `${method} ${path} answers 401 when signed out`, detail);
  }
  // A made-up route proves 404 still means "no such route" here, so the checks
  // above are not passing by accident.
  try {
    const control = await request(base, "GET", "/v1/definitely-not-a-route");
    record(control.status === 404, "an unknown route still answers 404", `got ${control.status}`);
  } catch (error) {
    record(false, "an unknown route still answers 404", String(error && error.message ? error.message : error));
  }
}

function expectedMigrations() {
  return readdirSync(join(REPO, "worker", "migrations"))
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

function runWrangler(command) {
  const attempts = [
    ["npx", ["--no-install", "wrangler", ...command]],
    ["npx", ["--yes", "wrangler", ...command]]
  ];
  for (const [bin, args] of attempts) {
    const run = spawnSync(bin, args, { cwd: REPO, encoding: "utf8", timeout: 120000 });
    if (run.error) continue;
    if (run.status === 0) return { ok: true, stdout: run.stdout || "", stderr: run.stderr || "" };
    if (/could not determine executable|command not found|ENOENT/i.test(String(run.stderr || "") + String(run.error || ""))) continue;
    return { ok: false, stdout: run.stdout || "", stderr: run.stderr || "" };
  }
  return { ok: false, missing: true, stdout: "", stderr: "" };
}

function checkMigrations() {
  const expected = expectedMigrations();
  if (!expected.length) { record(false, "the repo has migration files", "none found in worker/migrations"); return; }
  const command = [
    "d1", "execute", DB_NAME, "--remote", "--config", WRANGLER_CONFIG, "--json",
    "--command", "SELECT name FROM d1_migrations ORDER BY id"
  ];
  const run = runWrangler(command);
  if (run.missing) {
    record(null, "every migration is applied", "wrangler is not available here; run this check where wrangler is installed, or pass --skip-migrations to skip it", "unavailable");
    return;
  }
  if (!run.ok) {
    record(false, "every migration is applied", `wrangler failed: ${(run.stderr || run.stdout).trim().split("\n").slice(-2).join(" ")}`);
    return;
  }
  let applied = [];
  try {
    const parsed = JSON.parse(run.stdout);
    const rows = Array.isArray(parsed) ? (parsed[0] && parsed[0].results) || [] : (parsed.results || []);
    applied = rows.map((row) => row.name || row.NAME || "").filter(Boolean);
  } catch {
    // --json not supported on this wrangler: fall back to scanning the text output.
    applied = (run.stdout.match(/[0-9]{4}_[A-Za-z0-9_]+\.sql/g) || []);
  }
  const appliedSet = new Set(applied);
  const missing = expected.filter((name) => !appliedSet.has(name));
  record(missing.length === 0, "every migration in the repo is applied on the database",
    missing.length ? `missing: ${missing.join(", ")}` : `${expected.length} migrations applied`);
  const unknown = applied.filter((name) => !expected.includes(name));
  if (unknown.length) console.log(`note  the database has migrations this branch does not: ${unknown.join(", ")}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log("usage: node scripts/post-deploy-check.mjs [--base URL] [--skip-migrations]");
    return 0;
  }
  const base = String(args.base || process.env.PRIVATE_CHAT_API || DEFAULT_BASE).replace(/\/+$/, "");
  console.log(`checking ${base}`);
  console.log("");
  await checkReady(base);
  await checkEndpoints(base);
  if (args["skip-migrations"]) record(null, "every migration is applied", "skipped with --skip-migrations", "requested");
  else checkMigrations();

  const failed = results.filter((item) => item.ok === false);
  const skipped = results.filter((item) => item.ok === null);
  console.log("");
  console.log(`${results.length - failed.length - skipped.length} passed, ${failed.length} failed, ${skipped.length} skipped`);
  if (failed.length) {
    console.log("not safe to call this release live yet");
    return 1;
  }
  if (skipped.some((item) => item.skipReason !== "requested")) {
    console.log("the HTTP checks passed, but a check could not be run: do not treat this as a green deploy");
    return 2;
  }
  if (skipped.length) {
    console.log("the HTTP checks passed; the migration check was skipped, so run it before calling the release live");
  }
  console.log("all checks passed");
  return 0;
}

main().then((code) => { process.exitCode = code; }).catch((error) => {
  console.error("the check itself crashed:", error && error.message ? error.message : error);
  process.exitCode = 2;
});
