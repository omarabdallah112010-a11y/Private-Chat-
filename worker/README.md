# Private Chat AI Worker

Backend foundation for the Private Chat AI service. The static GitHub Pages site must never contain provider API keys.

## Features in this first foundation

- Cloudflare Worker API at `POST /v1/ai/chat`.
- Provider fallback order: Groq, Gemini, OpenRouter, then Cloudflare Workers AI.
- JWT verification (HS256) for an upstream account/authentication service.
- Per-user daily request accounting in D1.
- Strict message validation and origin allow-list.
- Conversation text is not written to D1 by this Worker.

## Required setup before deployment

1. Create a Cloudflare D1 database named `private-chat-db`.
2. Replace `database_id` in `wrangler.toml` with the ID returned by Cloudflare.
3. Apply the migration: `npm run db:migrate:remote`.
4. Apply all migrations, including 0002_security_and_messaging.sql, using the remote migration command. This adds account/session and ciphertext-only message schema foundations plus per-minute rate limiting.\n5. Set Worker secrets with Wrangler:
   - `AUTH_JWT_SECRET` (same signing secret as the app's authentication service).
   - `GROQ_API_KEY` (optional).
   - `GEMINI_API_KEY` (optional).
   - `OPENROUTER_API_KEY` (optional).
6. Configure `ALLOWED_ORIGINS` for the real app domains.
7. Deploy with `npm run deploy`.

Do not put secrets in GitHub files, browser JavaScript, chat messages, or screenshots. Use Cloudflare Worker secrets.

## Authentication contract

The app's authentication service must issue an HS256 JWT with:
- `sub`: stable internal user ID.
- `exp`: expiration time in Unix seconds.

This Worker intentionally does not create accounts or issue login tokens yet. It must not be exposed as an unauthenticated public AI endpoint.

## API request

```http
POST /v1/ai/chat
Authorization: Bearer <app-session-jwt>
Content-Type: application/json
```

```json
{
  "messages": [
    { "role": "user", "content": "اكتب لي ملخصًا قصيرًا" }
  ]
}
```

The client may send only user/assistant messages. The server owns the system prompt.

## Important limits

- The initial default is 20 requests per account per UTC day. Change `DAILY_REQUEST_LIMIT` after reviewing real provider quotas and operating costs.
- Provider free quotas are not identical and can change. Fallback handles provider errors; it does not promise unlimited free AI.
- The daily counter is an application limit, not a live reading of each provider's remaining quota.
- A request is counted before provider execution, including a failed provider attempt.
- Add a real account/authentication service and abuse controls before public launch.


## Security hardening added

The Worker now validates optional JWT issuer/audience claims, checks token time claims, limits request body size, enforces an account-level per-minute limit, and adds defensive HTTP response headers. Configure JWT_ISSUER and JWT_AUDIENCE only when the token issuer uses those exact values. The security schema is groundwork; it does not mean login, message APIs, or end-to-end encryption are complete.
