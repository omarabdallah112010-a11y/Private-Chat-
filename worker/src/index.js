const SYSTEM_PROMPT = `أنت Private Chat AI، مساعد داخل تطبيق مراسلة. أجب بوضوح وبالعربية عندما تكون لغة المستخدم عربية. لا تدّعِ تنفيذ إجراءات داخل التطبيق أو الوصول إلى بيانات لم تُرسل إليك.`;

const DEFAULT_ORDER = ["groq", "gemini", "openrouter", "cloudflare"];
const MAX_MESSAGES = 16;
const MAX_MESSAGE_CHARS = 5000;
const MAX_OUTPUT_TOKENS = 900;

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers }
  });
}

function allowedOrigin(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || "https://omarabdallah112010-a11y.github.io")
    .split(",").map(value => value.trim()).filter(Boolean);
  return allowed.includes(origin) ? origin : "";
}

function corsHeaders(request, env) {
  const origin = allowedOrigin(request, env);
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "Authorization, Content-Type",
    "access-control-max-age": "86400",
    "vary": "Origin"
  };
}

function base64UrlToBytes(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

async function verifyJwt(token, env) {
  if (!env?.AUTH_JWT_SECRET || env.AUTH_JWT_SECRET.length < 32 || !token) throw new Error("AUTH_NOT_CONFIGURED");
  if (typeof token !== "string" || token.length > 8192) throw new Error("INVALID_TOKEN");
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("INVALID_TOKEN");

  const header = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[0])));
  const claims = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[1])));
  if (header.alg !== "HS256" || typeof claims.sub !== "string" || !claims.sub) {
    throw new Error("INVALID_TOKEN");
  }
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(claims.exp) || claims.exp <= now) throw new Error("TOKEN_EXPIRED");
  if (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now + 30)) {
    throw new Error("INVALID_TOKEN");
  }
  if (claims.iat !== undefined && (!Number.isFinite(claims.iat) || claims.iat > now + 30 || claims.exp - claims.iat > 86400)) {
    throw new Error("INVALID_TOKEN");
  }
  if (env.JWT_ISSUER && claims.iss !== env.JWT_ISSUER) throw new Error("INVALID_TOKEN");
  if (env.JWT_AUDIENCE) {
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(env.JWT_AUDIENCE)) throw new Error("INVALID_TOKEN");
  }

  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(env.AUTH_JWT_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["verify"]
  );
  const valid = await crypto.subtle.verify(
    "HMAC", key, base64UrlToBytes(parts[2]),
    new TextEncoder().encode(parts[0] + "." + parts[1])
  );
  if (!valid) throw new Error("INVALID_TOKEN");
  if (typeof claims.jti !== "string" || !claims.jti) throw new Error("INVALID_TOKEN");
  return { userId: claims.sub, sessionId: claims.jti };
}

async function authenticate(request, env) {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match || !env.DB) throw new Error("UNAUTHORIZED");
  const identity = await verifyJwt(match[1], env);
  const session = await env.DB.prepare(
    "SELECT s.id FROM user_sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.user_id = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.disabled_at IS NULL"
  ).bind(identity.sessionId, identity.userId, new Date().toISOString()).first();
  if (!session) throw new Error("UNAUTHORIZED");
  return identity;
}

function base64UrlEncode(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function sha256Base64(value) {
  return base64UrlEncode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}

async function passwordHash(password, saltBytes) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: saltBytes, iterations: 310000, hash: "SHA-256" }, key, 256
  );
  return base64UrlEncode(new Uint8Array(bits));
}

function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function issueSession(env, userId) {
  if (!env.AUTH_JWT_SECRET || env.AUTH_JWT_SECRET.length < 32) throw new Error("AUTH_NOT_CONFIGURED");
  const now = Math.floor(Date.now() / 1000);
  const sessionId = crypto.randomUUID();
  const expiresAt = new Date((now + 43200) * 1000).toISOString();
  const claims = {
    sub: userId, jti: sessionId, iat: now, exp: now + 43200,
    iss: env.JWT_ISSUER || undefined, aud: env.JWT_AUDIENCE || undefined
  };
  const header = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = base64UrlEncode(new TextEncoder().encode(JSON.stringify(claims)));
  const unsigned = header + "." + payload;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(env.AUTH_JWT_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(unsigned)));
  const token = unsigned + "." + base64UrlEncode(signature);
  await env.DB.prepare(
    "INSERT INTO user_sessions (id, user_id, token_hash, device_label, expires_at) VALUES (?, ?, ?, ?, ?)"
  ).bind(sessionId, userId, await sha256Base64(token), "Private Chat client", expiresAt).run();
  return { accessToken: token, tokenType: "Bearer", expiresIn: 43200 };
}

async function authRateLimit(request, env) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  return reserveMinuteUsage(env, "authip:" + await sha256Base64(ip));
}

async function readAuthBody(request) {
  const type = request.headers.get("content-type") || "";
  if (!type.toLowerCase().includes("application/json")) throw new Error("JSON_REQUIRED");
  const length = Number(request.headers.get("content-length") || 0);
  if (length > 8192) throw new Error("REQUEST_TOO_LARGE");
  const raw = await request.text();
  if (raw.length > 8192) throw new Error("REQUEST_TOO_LARGE");
  let body;
  try { body = JSON.parse(raw); } catch { throw new Error("INVALID_JSON"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("INVALID_JSON");
  return body;
}

async function createPrivateId(env) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const bytes = new Uint32Array(2);
    crypto.getRandomValues(bytes);
    const value = (BigInt(bytes[0]) << 32n) | BigInt(bytes[1]);
    const id = String(1000000000n + (value % 9000000000n));
    const exists = await env.DB.prepare("SELECT id FROM users WHERE private_id = ?").bind(id).first();
    if (!exists) return id;
  }
  throw new Error("PRIVATE_ID_GENERATION_FAILED");
}

async function handleRegister(request, env) {
  if (!env.AUTH_JWT_SECRET || env.AUTH_JWT_SECRET.length < 32) return json({ error: "AUTH_NOT_CONFIGURED" }, 503);
  if (!env.DB) return json({ error: "DATABASE_NOT_CONFIGURED" }, 503);
  const rate = await authRateLimit(request, env).catch(() => null);
  if (!rate) return json({ error: "RATE_LIMIT_STORE_UNAVAILABLE" }, 503);
  if (!rate.allowed) return json({ error: "RATE_LIMITED" }, 429);
  let body;
  try { body = await readAuthBody(request); } catch (e) { return json({ error: e.message }, 400); }
  const username = typeof body.username === "string" ? body.username.normalize("NFKC").trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!/^[\p{L}\p{N}_]{3,24}$/u.test(username)) return json({ error: "INVALID_USERNAME" }, 400);
  if (password.length < 12 || password.length > 128) return json({ error: "PASSWORD_REQUIREMENTS" }, 400);
  try {
    const userId = crypto.randomUUID();
    const privateId = await createPrivateId(env);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const hash = await passwordHash(password, salt);
    await env.DB.prepare(
      "INSERT INTO users (id, private_id, username, password_hash, password_salt) VALUES (?, ?, ?, ?, ?)"
    ).bind(userId, privateId, username, hash, base64UrlEncode(salt)).run();
    const session = await issueSession(env, userId);
    await writeSecurityEvent(env, userId, "account_registered");
    return json({ ok: true, user: { id: userId, privateId, username }, ...session }, 201);
  } catch (e) {
    if (String(e.message || "").toLowerCase().includes("unique")) return json({ error: "USERNAME_UNAVAILABLE" }, 409);
    return json({ error: e.message === "AUTH_NOT_CONFIGURED" ? "AUTH_NOT_CONFIGURED" : "REGISTRATION_FAILED" }, 503);
  }
}

async function handleLogin(request, env) {
  if (!env.AUTH_JWT_SECRET || env.AUTH_JWT_SECRET.length < 32) return json({ error: "AUTH_NOT_CONFIGURED" }, 503);
  if (!env.DB) return json({ error: "DATABASE_NOT_CONFIGURED" }, 503);
  const rate = await authRateLimit(request, env).catch(() => null);
  if (!rate) return json({ error: "RATE_LIMIT_STORE_UNAVAILABLE" }, 503);
  if (!rate.allowed) return json({ error: "RATE_LIMITED" }, 429);
  let body;
  try { body = await readAuthBody(request); } catch (e) { return json({ error: e.message }, 400); }
  const identifier = typeof body.identifier === "string" ? body.identifier.normalize("NFKC").trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!identifier || !password || identifier.length > 64 || password.length > 128) {
    return json({ error: "INVALID_CREDENTIALS" }, 401);
  }
  const user = await env.DB.prepare(
    "SELECT id, private_id, username, password_hash, password_salt FROM users WHERE disabled_at IS NULL AND (username = ? COLLATE NOCASE OR private_id = ?) LIMIT 1"
  ).bind(identifier, identifier).first();
  const salt = user ? base64UrlToBytes(user.password_salt) : new Uint8Array(16);
  const computed = await passwordHash(password, salt);
  if (!user || !constantTimeEqual(computed, user.password_hash)) {
    await writeSecurityEvent(env, user?.id || "unknown", "login_failed");
    return json({ error: "INVALID_CREDENTIALS" }, 401);
  }
  const session = await issueSession(env, user.id);
  await writeSecurityEvent(env, user.id, "login_succeeded");
  return json({ ok: true, user: { id: user.id, privateId: user.private_id, username: user.username }, ...session });
}

async function handleMe(request, env) {
  let identity;
  try { identity = await authenticate(request, env); }
  catch { return json({ error: "UNAUTHORIZED" }, 401); }
  const user = await env.DB.prepare(
    "SELECT id, private_id, username, created_at FROM users WHERE id = ? AND disabled_at IS NULL"
  ).bind(identity.userId).first();
  if (!user) return json({ error: "ACCOUNT_UNAVAILABLE" }, 403);
  return json({ ok: true, user: { id: user.id, privateId: user.private_id, username: user.username, createdAt: user.created_at } });
}

async function handleLogout(request, env) {
  let identity;
  try { identity = await authenticate(request, env); }
  catch { return json({ error: "UNAUTHORIZED" }, 401); }
  await env.DB.prepare(
    "UPDATE user_sessions SET revoked_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ? AND revoked_at IS NULL"
  ).bind(identity.sessionId, identity.userId).run();
  await writeSecurityEvent(env, identity.userId, "logout");
  return json({ ok: true, message: "تم تسجيل الخروج." });
}
function validateMessages(messages) {
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > MAX_MESSAGES) {
    throw new Error("INVALID_MESSAGES");
  }
  let totalChars = 0;
  const clean = messages.map(message => {
    if (!message || !["user", "assistant"].includes(message.role) ||
        typeof message.content !== "string" ||
        message.content.length < 1 || message.content.length > MAX_MESSAGE_CHARS) {
      throw new Error("INVALID_MESSAGE");
    }
    totalChars += message.content.length;
    return { role: message.role, content: message.content };
  });
  if (clean[clean.length - 1].role !== "user" || totalChars > 16000) {
    throw new Error("INVALID_MESSAGES");
  }
  return clean;
}

async function reserveMinuteUsage(env, userId) {
  const minute = new Date().toISOString().slice(0, 16);
  const limit = Math.max(1, Number(env.PER_MINUTE_REQUEST_LIMIT || 8));
  const result = await env.DB.prepare(
    `INSERT INTO api_rate_limits (user_id, window_start, request_count)
     VALUES (?, ?, 1)
     ON CONFLICT(user_id, window_start) DO UPDATE SET request_count = request_count + 1
     WHERE request_count < ?
     RETURNING request_count`
  ).bind(userId, minute, limit).first();
  return { allowed: !!result, limit, used: result?.request_count || limit };
}

async function writeSecurityEvent(env, userId, eventType) {
  try {
    await env.DB.prepare(
      "INSERT INTO security_events (user_id, event_type, created_at) VALUES (?, ?, CURRENT_TIMESTAMP)"
    ).bind(userId, eventType).run();
  } catch {
    // Security telemetry must never include message content or block a valid request.
  }
}

async function reserveDailyUsage(env, userId, chars) {
  const date = new Date().toISOString().slice(0, 10);
  const limit = Math.max(1, Number(env.DAILY_REQUEST_LIMIT || 20));
  const result = await env.DB.prepare(
    `INSERT INTO ai_daily_usage (user_id, usage_date, request_count, prompt_chars, updated_at)
     VALUES (?, ?, 1, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id, usage_date) DO UPDATE SET
       request_count = request_count + 1,
       prompt_chars = prompt_chars + excluded.prompt_chars,
       updated_at = CURRENT_TIMESTAMP
     WHERE request_count < ?
     RETURNING request_count, prompt_chars`
  ).bind(userId, date, chars, limit).first();

  if (!result) return { allowed: false, limit, date };
  return { allowed: true, limit, date, used: result.request_count };
}

async function openAiCompatible(url, apiKey, model, messages) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      messages: [{ role: "system", content: SYSTEM_PROMPT }, ...messages],
      max_tokens: MAX_OUTPUT_TOKENS,
      temperature: 0.6,
      stream: false
    }),
    signal: AbortSignal.timeout(25000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data?.error?.message || `Provider returned HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new Error("EMPTY_PROVIDER_RESPONSE");
  return { text: content.trim(), model: data.model || model };
}

async function callProvider(name, env, messages) {
  if (name === "groq") {
    if (!env.GROQ_API_KEY) throw new Error("PROVIDER_NOT_CONFIGURED");
    return openAiCompatible(
      "https://api.groq.com/openai/v1/chat/completions",
      env.GROQ_API_KEY,
      env.GROQ_MODEL || "llama-3.3-70b-versatile",
      messages
    );
  }
  if (name === "gemini") {
    if (!env.GEMINI_API_KEY) throw new Error("PROVIDER_NOT_CONFIGURED");
    return openAiCompatible(
      "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      env.GEMINI_API_KEY,
      env.GEMINI_MODEL || "gemini-3.8-flash",
      messages
    );
  }
  if (name === "openrouter") {
    if (!env.OPENROUTER_API_KEY) throw new Error("PROVIDER_NOT_CONFIGURED");
    return openAiCompatible(
      "https://openrouter.ai/api/v1/chat/completions",
      env.OPENROUTER_API_KEY,
      env.OPENROUTER_MODEL || "openrouter/free",
      messages
    );
  }
  if (name === "cloudflare") {
    if (!env.AI) throw new Error("PROVIDER_NOT_CONFIGURED");
    const model = env.CLOUDFLARE_MODEL || "@cf/meta/llama-3.1-8b-instruct";
    const result = await env.AI.run(model, {
      messages: [{ role: "system", content: SYSTEM_PROMPT }, ...messages],
      max_tokens: MAX_OUTPUT_TOKENS
    });
    const text = result?.response || result?.result?.response;
    if (typeof text !== "string" || !text.trim()) throw new Error("EMPTY_PROVIDER_RESPONSE");
    return { text: text.trim(), model };
  }
  throw new Error("UNKNOWN_PROVIDER");
}

async function handleChat(request, env) {
  if (!env.DB) return json({ error: "DATABASE_NOT_CONFIGURED" }, 503);
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) return json({ error: "JSON_REQUIRED" }, 415);
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > 65536) return json({ error: "REQUEST_TOO_LARGE" }, 413);
  let identity;
  try {
    identity = await authenticate(request, env);
  } catch (error) {
    return json({ error: error.message === "TOKEN_EXPIRED" ? "TOKEN_EXPIRED" : "UNAUTHORIZED" }, 401);
  }

  const rate = await reserveMinuteUsage(env, identity.userId).catch(() => null);
  if (!rate) return json({ error: "RATE_LIMIT_STORE_UNAVAILABLE" }, 503);
  if (!rate.allowed) {
    await writeSecurityEvent(env, identity.userId, "rate_limit_exceeded");
    return json({ error: "RATE_LIMITED", retryAfterSeconds: 60 }, 429);
  }

  let rawBody;
  try { rawBody = await request.text(); }
  catch { return json({ error: "INVALID_BODY" }, 400); }
  if (rawBody.length > 65536) return json({ error: "REQUEST_TOO_LARGE" }, 413);
  let body;
  try { body = JSON.parse(rawBody); }
  catch { return json({ error: "INVALID_JSON" }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "INVALID_JSON" }, 400);

  let messages;
  try { messages = validateMessages(body.messages); }
  catch (error) { return json({ error: error.message }, 400); }

  const chars = messages.reduce((sum, item) => sum + item.content.length, 0);
  let quota;
  try { quota = await reserveDailyUsage(env, identity.userId, chars); }
  catch { return json({ error: "USAGE_STORE_UNAVAILABLE" }, 503); }
  if (!quota.allowed) {
    return json({
      error: "DAILY_LIMIT_REACHED",
      message: "انتهى وقت استخدام Private Chat AI، يرجى العودة بعد تجدد الحصة.",
      limit: quota.limit,
      resetDate: quota.date
    }, 429);
  }

  const configuredOrder = (env.AI_PROVIDER_ORDER || DEFAULT_ORDER.join(","))
    .split(",").map(item => item.trim().toLowerCase()).filter(Boolean);
  const tried = [];
  for (const provider of configuredOrder) {
    try {
      const result = await callProvider(provider, env, messages);
      await writeSecurityEvent(env, identity.userId, "ai_request_succeeded");
      return json({
        ok: true,
        assistant: { role: "assistant", content: result.text },
        provider,
        model: result.model,
        usage: { usedToday: quota.used, dailyLimit: quota.limit, resetDate: quota.date },
        fallbackUsed: tried.length > 0
      }, 200);
    } catch (error) {
      if (error.message === "PROVIDER_NOT_CONFIGURED") continue;
      tried.push({ provider, status: error.status || "network_or_provider_error" });
    }
  }

  await writeSecurityEvent(env, identity.userId, "ai_providers_unavailable");
  return json({
    error: "ALL_PROVIDERS_UNAVAILABLE",
    message: "انتهى وقت استخدام Private Chat AI أو أن جميع مزوّدي الخدمة غير متاحين حاليًا.",
    usage: { usedToday: quota.used, dailyLimit: quota.limit, resetDate: quota.date },
    providersTried: tried.map(item => item.provider)
  }, 503);
}

export default {
  async fetch(request, env) {
    const headers = {
      ...corsHeaders(request, env),
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
      "permissions-policy": "camera=(), microphone=(), geolocation=()",
      "cache-control": "no-store"
    };
    if (!["GET", "POST", "OPTIONS"].includes(request.method)) {
      return json({ error: "METHOD_NOT_ALLOWED" }, 405, headers);
    }
    if (request.method === "OPTIONS") {
      if (!headers["access-control-allow-origin"]) return new Response(null, { status: 403 });
      return new Response(null, { status: 204, headers });
    }
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, service: "Private Chat AI API", version: "0.1.0" }, 200, headers);
    }
    if (request.headers.get("Origin") && !headers["access-control-allow-origin"]) {
      return json({ error: "ORIGIN_NOT_ALLOWED" }, 403, headers);
    }
    let response = null;
    if (request.method === "POST" && url.pathname === "/v1/auth/register") response = await handleRegister(request, env);
    else if (request.method === "POST" && url.pathname === "/v1/auth/login") response = await handleLogin(request, env);
    else if (request.method === "GET" && url.pathname === "/v1/auth/me") response = await handleMe(request, env);
    else if (request.method === "POST" && url.pathname === "/v1/auth/logout") response = await handleLogout(request, env);
    else if (request.method === "POST" && url.pathname === "/v1/ai/chat") response = await handleChat(request, env);
    if (response) {
      const merged = new Headers(response.headers);
      for (const [key, value] of Object.entries(headers)) if (value) merged.set(key, value);
      merged.set("cache-control", "no-store");
      return new Response(response.body, { status: response.status, headers: merged });
    }
    return json({ error: "NOT_FOUND" }, 404, headers);
  }
};
