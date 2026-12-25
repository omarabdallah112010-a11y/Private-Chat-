#!/usr/bin/env node
// Proves the TURN provider really hands out working credentials, without ever
// printing the key.
//
//   METERED_APP_NAME=private-chat-omar METERED_API_KEY=... node scripts/verify-turn.mjs
//   TURN_PROVIDER=cloudflare TURN_KEY_ID=... TURN_KEY_API_TOKEN=... node scripts/verify-turn.mjs
//
// It calls the provider the same way the Worker does and prints only what is
// safe: whether relay servers came back, which transports, and whether the
// credential looks populated. Exit 0 when the credentials are usable.
const provider = String(process.env.TURN_PROVIDER || "metered").trim().toLowerCase();

function redact(text, secret) {
  return secret ? String(text).split(secret).join("[redacted]") : String(text);
}

// Metered has two ways in, and they take different keys:
//   GET  /api/v1/turn/credentials?apiKey=   with the Credential API Key
//   POST /api/v1/turn/credential?secretKey= with the Secret Key
// This tries whichever keys are present and reports which one actually worked.
// Metered's credential object carries username/password but not the urls; its
// relay urls are fixed, so they are attached here.
const METERED_URLS = [
  "stun:stun.relay.metered.ca:80",
  "turn:global.relay.metered.ca:80",
  "turn:global.relay.metered.ca:80?transport=tcp",
  "turn:global.relay.metered.ca:443",
  "turns:global.relay.metered.ca:443?transport=tcp"
];

function normalizeMetered(data) {
  const list = Array.isArray(data) ? data : (Array.isArray(data.iceServers) ? data.iceServers : (data ? [data] : []));
  return list.filter((item) => item && (item.urls || (item.username && (item.password || item.credential))))
    .map((item) => ({
      urls: item.urls || METERED_URLS,
      username: item.username,
      credential: item.credential || item.password
    }));
}

async function metered() {
  const app = process.env.METERED_APP_NAME;
  const credentialKey = process.env.METERED_API_KEY;
  const secretKey = process.env.METERED_SECRET_KEY;
  if (!app) return { error: "METERED_APP_NAME is required" };
  if (!credentialKey && !secretKey) return { error: "METERED_API_KEY (credential key) or METERED_SECRET_KEY is required" };
  const attempts = [];

  if (credentialKey) {
    const url = `https://${encodeURIComponent(app)}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(credentialKey)}`;
    try {
      const response = await fetch(url, { headers: { accept: "application/json" } });
      const text = await response.text();
      if (response.ok) {
        const servers = normalizeMetered(JSON.parse(text));
        if (servers.length) return { servers, method: "GET credentials with the Credential API Key" };
        attempts.push(`GET credentials (credential key): 200 but no relay fields (keys: ${Object.keys(JSON.parse(text)).join(",")})`);
      } else {
        attempts.push(`GET credentials (credential key): ${response.status} ${redact(text.slice(0, 120), credentialKey)}`);
      }
    } catch (error) {
      attempts.push(`GET credentials (credential key): ${error.message}`);
    }
  }

  if (secretKey) {
    const url = `https://${encodeURIComponent(app)}.metered.live/api/v1/turn/credential?secretKey=${encodeURIComponent(secretKey)}`;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ expiryInSeconds: 3600 })
      });
      const text = await response.text();
      if (response.ok) {
        const parsed = JSON.parse(text);
        const servers = normalizeMetered(parsed);
        if (servers.length) return { servers, method: "POST credential with the Secret Key" };
        attempts.push(`POST credential (secret key): 200 but no relay fields (keys: ${Object.keys(parsed).join(",")})`);
      } else {
        attempts.push(`POST credential (secret key): ${response.status} ${redact(text.slice(0, 120), secretKey)}`);
      }
    } catch (error) {
      attempts.push(`POST credential (secret key): ${error.message}`);
    }
  }

  return { error: "no Metered path returned relay credentials:\n  - " + attempts.join("\n  - ") };
}

async function cloudflare() {
  const keyId = process.env.TURN_KEY_ID;
  const token = process.env.TURN_KEY_API_TOKEN;
  if (!keyId || !token) return { error: "TURN_KEY_ID and TURN_KEY_API_TOKEN are both required" };
  const response = await fetch(
    `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ ttl: 3600 })
    }
  );
  const text = await response.text();
  if (!response.ok) return { error: `Cloudflare answered ${response.status}: ${redact(text.slice(0, 200), token)}` };
  const data = JSON.parse(text);
  const list = Array.isArray(data.iceServers) ? data.iceServers : (data.iceServers ? [data.iceServers] : []);
  return { servers: list };
}

function report(result) {
  if (result.error) {
    console.log("FAIL  " + result.error);
    return 1;
  }
  const urls = result.servers.flatMap((item) => (Array.isArray(item.urls) ? item.urls : [item.urls]));
  const turn = urls.filter((url) => /^turns?:/.test(String(url)));
  const stun = urls.filter((url) => /^stuns?:/.test(String(url)));
  const withCredentials = result.servers.filter((item) => item.username && item.credential);
  console.log(`provider: ${provider}`);
  if (result.method) console.log(`PASS  ${result.method}`);
  console.log(`PASS  ${stun.length} STUN url(s), ${turn.length} TURN url(s)`);
  console.log(`PASS  ${withCredentials.length} server(s) carry a username and a credential`);
  console.log("      " + urls.join("\n      "));
  const ok = turn.length > 0 && withCredentials.length > 0;
  console.log(ok ? "PASS  relay credentials look usable" : "FAIL  no relay credentials came back");
  return ok ? 0 : 1;
}

const run = provider === "cloudflare" ? cloudflare : provider === "metered" ? metered : async () => ({ error: `unknown TURN_PROVIDER "${provider}"` });
run().then((result) => { process.exitCode = report(result); }).catch((error) => {
  console.log("FAIL  the check itself crashed: " + (error && error.message ? error.message : error));
  process.exitCode = 1;
});
