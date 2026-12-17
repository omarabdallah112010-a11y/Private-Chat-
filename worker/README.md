# Private Chat AI Worker

Cloudflare Worker backend foundation for Private Chat. The GitHub Pages site is static and must never contain provider API keys.

## Implemented in the Worker source

- `POST /v1/ai/chat` with authenticated requests and provider fallback: Groq, Gemini, OpenRouter, then Cloudflare Workers AI.
- Account registration, username/Private ID login, profile lookup, and session logout.
- PBKDF2-HMAC-SHA-256 password hashing with per-account random salt.
- HS256 bearer tokens backed by revocable D1 sessions.
- Per-account daily AI request accounting and per-minute rate limiting.
- Strict request validation, CORS origin allow-list, and defensive response headers.
- AI conversation prompts are not persisted by the Worker.

## D1 schema

Migrations are stored in `worker/migrations` and applied in numeric order:

1. `0001_ai_usage.sql`: daily Private Chat AI usage.
2. `0002_core_schema.sql`: users, sessions, conversations, membership, ciphertext-only message records, blocks, reports, rate limits, and security events.
3. `0003_auth_constraints.sql`: case-insensitive unique usernames and Private ID index.

The `messages` table contains encrypted-payload fields only; it deliberately has no plaintext message body. This is only a database foundation. The app does not yet implement a reviewed end-to-end encryption protocol, client key management, or messaging API. Do not store real private conversations in this development backend.

## Local setup and migration checks

Install dependencies:

```sh
npm install
```

Apply migrations to a local D1 database:

```sh
npm run db:migrate:local
```

The Android CI workflow also executes every SQL migration against an in-memory SQLite database and checks the expected tables and ciphertext-only message schema.

## Required setup before remote deployment

1. Create a D1 database named `private-chat-db` in your own Cloudflare account.
2. Replace `database_id` in `worker/wrangler.toml` with the real D1 database ID.
3. Apply migrations: `npm run db:migrate:remote`.
4. Set Worker secrets using Wrangler:
   - `AUTH_JWT_SECRET`: a long random secret, at least 32 characters.
   - `GROQ_API_KEY`, `GEMINI_API_KEY`, and `OPENROUTER_API_KEY`: optional provider credentials.
5. Configure `ALLOWED_ORIGINS` for the final website and app origins.
6. Deploy only after reviewing the configuration: `npm run deploy:worker`.

Never put secrets in GitHub files, browser JavaScript, chat messages, screenshots, or APK assets. Set them as Cloudflare Worker secrets. Do not send secrets in this chat.

## Authentication API

- `POST /v1/auth/register` with `{ "username": "...", "password": "..." }` creates an account and returns its Private ID plus a 12-hour bearer token.
- `POST /v1/auth/login` with `{ "identifier": "username-or-private-id", "password": "..." }` starts a session.
- `GET /v1/auth/me` returns the authenticated account profile.
- `POST /v1/auth/logout` revokes the current session.

Usernames must be 3-24 Unicode letters, digits, or underscores. Passwords must be 12-128 characters. Raw passwords are never stored. Tokens are linked to server-side session rows, and authenticated requests check that the session remains active.

## Private Chat AI API

```http
POST /v1/ai/chat
Authorization: Bearer <app-session-jwt>
Content-Type: application/json
```

The client may send only user/assistant messages; the server owns the system prompt.

## Important limits and unfinished work

- The default application quota is 20 requests per account per UTC day. It is not a live reading of provider quota.
- Provider free quotas differ and may change; fallback does not mean unlimited free usage.
- The account API has no password recovery, verified contact method, account-management UI, refresh-token rotation, or device/session management UI yet.
- Messaging endpoints, membership authorization, client-side end-to-end encryption, key exchange/recovery, attachments, and multi-device support are not implemented.
- Admin roles, server-side moderation endpoints, and audit-controlled admin tools are not implemented.
- Automated migration smoke tests are added, but full API tests, dependency scanning, penetration testing, independent cryptographic review, and production deployment remain required.
- The Android APK workflow builds a debug wrapper. It is not a finished messaging app or a production release.

Do not describe Private Chat as fully secure or end-to-end encrypted until the missing controls are implemented, tested, and independently reviewed.
