# Private Chat AI Worker

Backend foundation for the Private Chat AI service. The static GitHub Pages site must never contain provider API keys.

## Features in this first foundation

- Cloudflare Worker API at `POST /v1/ai/chat`.
- Provider fallback order: Groq, Gemini, OpenRouter, then Cloudflare Workers AI.
- Account registration, login, session validation, and logout using server-issued HS256 JWTs.
- Per-user daily request accounting in D1.
- Strict message validation and origin allow-list.
- Conversation text is not written to D1 by this Worker.

## Required setup before deployment

1. Create a Cloudflare D1 database named `private-chat-db`.
2. Replace `database_id` in `wrangler.toml` with the ID returned by Cloudflare.
3. Apply every pending migration (0001 through 0003): `npm run db:migrate:remote`.
4. Set Worker secrets with Wrangler:
   - `AUTH_JWT_SECRET` (a long random secret used only by the Worker).
   - `GROQ_API_KEY` (optional).
   - `GEMINI_API_KEY` (optional).
   - `OPENROUTER_API_KEY` (optional).
5. Configure `ALLOWED_ORIGINS` for the real app domains.
6. Deploy with `npm run deploy`.

Do not put secrets in GitHub files, browser JavaScript, chat messages, or screenshots. Use Cloudflare Worker secrets.

## Authentication API

The Worker now provides these account endpoints:
- `POST /v1/auth/register` with `{ "username": "...", "password": "..." }` creates an account and returns its Private ID plus a 12-hour bearer token.
- `POST /v1/auth/login` with `{ "identifier": "username-or-private-id", "password": "..." }` starts a session.
- `GET /v1/auth/me` returns the authenticated account profile.
- `POST /v1/auth/logout` revokes the current session.

Usernames must be 3-24 Unicode letters, digits, or underscores. Passwords must be 12-128 characters. Passwords are stored as PBKDF2-HMAC-SHA-256 hashes with a unique random salt (310,000 iterations); raw passwords are never stored. Tokens are HS256 JWTs linked to a server-side session row, and every authenticated request checks that the session remains active. Logout revokes that session immediately.

Set `AUTH_JWT_SECRET` as a Cloudflare Worker secret using a random value of at least 32 characters (`npx wrangler secret put AUTH_JWT_SECRET`). Never paste the value into GitHub files or this chat. `JWT_ISSUER` and `JWT_AUDIENCE` are optional Worker variables; if set, the same exact values are embedded in and checked against issued tokens.

This is the backend account foundation. A registration/login screen, password recovery, verified contact method, and full chat client still need to be built. Do not expose AI endpoints without the D1 migrations and authentication secret.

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
- Password recovery, verified contact methods, account-management UI, and broader abuse controls are still required before public launch.


## Security hardening added

The Worker now validates JWT signatures and session state, checks token time claims, limits request body size, enforces account-level and IP-hash-based per-minute limits, and adds defensive HTTP response headers. Account registration/login/session/logout APIs are implemented; messaging endpoints and end-to-end encryption are not.


## Messaging encryption status

The database includes a ciphertext-only message table as a schema foundation. End-to-end encryption is not yet implemented: there is no chat client, key exchange, device-key storage, key recovery, or reviewed cryptographic protocol. Do not store real messages in this development backend yet.
