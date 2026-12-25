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

async function metered() {
  const app = process.env.METERED_APP_NAME;
  const key = process.env.METERED_API_KEY;
  if (!app || !key) return { error: "METERED_APP_NAME and METERED_API_KEY are both required" };
  const url = `https://${encodeURIComponent(app)}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(key)}`;
  const response = await fetch(url, { headers: { accept: "application/json" } });
  const text = await response.text();
  if (!response.ok) {
    return { error: `Metered answered ${response.status}: ${redact(text.slice(0, 200), key)}` };
  }
  let data;
  try { data = JSON.parse(text); } catch { return { error: "Metered answered with something that is not JSON" }; }
  const list = Array.isArray(data) ? data : (Array.isArray(data.iceServers) ? data.iceServers : [data]);
  return { servers: list.filter((item) => item && item.urls) };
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
