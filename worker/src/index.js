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

async function verifyJwt(token, secret) {
  if (!secret || !token) throw new Error("AUTH_NOT_CONFIGURED");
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
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["verify"]
  );
  const valid = await crypto.subtle.verify(
    "HMAC", key, base64UrlToBytes(parts[2]),
    new TextEncoder().encode(parts[0] + "." + parts[1])
  );
  if (!valid) throw new Error("INVALID_TOKEN");
  return { userId: claims.sub };
}

async function authenticate(request, env) {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) throw new Error("UNAUTHORIZED");
  return verifyJwt(match[1], env.AUTH_JWT_SECRET);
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
    if (request.method === "POST" && url.pathname === "/v1/ai/chat") {
      if (request.headers.get("Origin") && !headers["access-control-allow-origin"]) return json({ error: "ORIGIN_NOT_ALLOWED" }, 403);
      const response = await handleChat(request, env);
      const merged = new Headers(response.headers);
      for (const [key, value] of Object.entries(headers)) if (value) merged.set(key, value);
      merged.set("cache-control", "no-store");
      return new Response(response.body, { status: response.status, headers: merged });
    }
    return json({ error: "NOT_FOUND" }, 404, headers);
  }
};
