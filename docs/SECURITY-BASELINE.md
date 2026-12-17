# Private Chat Security Baseline

This document separates source-code controls and database foundations from features that have not been implemented or deployed.

## Implemented in the Worker source

- HS256 JWT signature verification, expiry checks, optional issuer/audience checks, optional nbf and bounded iat validation.
- JSON request validation and request-size limits.
- Per-account minute rate limit and per-account daily AI request quota in D1.
- Security events do not store message content.
- Provider credentials are read from Worker secrets, never browser code.
- CORS allow-list for browser origins; native clients must still present a valid bearer token.
- no-store, nosniff, no-referrer, frame denial, and restrictive permissions headers.
- AI request validation rejects client-supplied system roles and limits message counts and lengths.
- Account registration, login, profile lookup, logout, PBKDF2 password hashing, and revocable server-side sessions.

## Database foundations

- Migration 0001 creates Private Chat AI daily usage accounting.
- Migration 0002 creates users, sessions, conversations, conversation membership, encrypted message records, blocks, reports, API rate limits, and security events.
- Migration 0003 adds username uniqueness and Private ID indexing.
- The encrypted message table stores ciphertext, nonce, and crypto version only; it has no plaintext body column.

These tables are schema groundwork, not proof of end-to-end encryption or a complete messaging service. No chat read/write API or client-side cryptographic protocol is currently implemented. Do not store real private conversations in this development backend.

## Required deployment configuration

- Create the D1 database and replace the placeholder database ID in `worker/wrangler.toml`.
- Apply migrations 0001 through 0003 before deploying.
- Set AUTH_JWT_SECRET as a random Cloudflare Worker secret of at least 32 characters.
- Keep provider API keys in Worker secrets.
- Configure ALLOWED_ORIGINS for the final website and app domains.
- JWT_ISSUER and JWT_AUDIENCE are optional Worker variables; when configured, the Worker embeds and validates them.

## Not yet implemented or verified

- Password recovery, verified contact methods, account-management UI, refresh-token rotation, and device/session management UI.
- Messaging endpoints and authorization-aware conversation membership checks.
- Client-side end-to-end encryption, key exchange, key backup/recovery, and multi-device key management.
- Attachment encryption, private object storage, malware/type/size validation.
- Backup encryption, restore drills, retention/deletion workflows.
- Admin role enforcement, moderation endpoints, and audited admin controls.
- Automated API tests, dependency scanning, penetration testing, independent cryptographic review, and production deployment.

## Release gate

Do not claim that the product guarantees safety, is fully secure, or has end-to-end encryption until the relevant controls are implemented, tested, and independently reviewed. Do not use real private messages or credentials in this development environment.
