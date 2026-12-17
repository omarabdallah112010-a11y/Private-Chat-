# Private Chat Security Baseline

This document distinguishes implemented controls from foundations that still require an application and deployment.

## Implemented in the AI Worker source
- HS256 JWT signature verification, expiry checks, optional issuer/audience checks, optional nbf and bounded iat validation.
- Rejects non-JSON requests and bodies larger than 64 KiB.
- Per-account minute rate limit and per-account daily AI request quota in D1.
- Security events do not store message content.
- Provider credentials are read from Worker secrets, never browser code.
- CORS allow-list for browser origins; native clients must still present a valid bearer token.
- no-store, nosniff, no-referrer, frame denial, and restrictive permissions headers.
- AI request validation rejects client-supplied system roles and limits message counts and lengths.

## Database foundations
Migration 0002 adds account/session, conversation membership, ciphertext-only message, block, report, rate-limit, and security-event tables.
The message table deliberately has no plaintext body column. This is a schema foundation, not a completed end-to-end encryption implementation. Do not store real conversations until client-side cryptography, key backup/recovery, multi-device behavior, and independent review are complete.

## Required deployment configuration
- AUTH_JWT_SECRET: random secret of at least 32 characters, stored only as a Cloudflare Worker secret.
- JWT_ISSUER and JWT_AUDIENCE: optional Worker variables; when configured, the Worker embeds and validates them.
- Provider API keys must be Cloudflare Worker secrets.
- PER_MINUTE_REQUEST_LIMIT is configurable; default is 8 requests per account per minute. Migration 0002 is required.

## Implemented account controls\n- Registration, username/private-ID login, profile lookup, and logout endpoints.\n- PBKDF2-HMAC-SHA-256 password hashing with a per-user random salt.\n- 12-hour HS256 bearer tokens linked to revocable D1 sessions.\n- Server-side session checks on authenticated endpoints and IP-hash-based auth rate limiting.\n\n## Not yet implemented or verified
- Password recovery, verified contact methods, account-management UI, refresh-token rotation, and device/session management UI.
- Messaging endpoints and authorization-aware conversation membership checks. No chat read/write API exists yet.
- Client-side end-to-end encryption and key management. The ciphertext-only schema is only groundwork; use a reviewed protocol and independent cryptographic review.
- Attachment encryption, private object storage, malware/type/size validation.
- Backup encryption, restore drills, retention/deletion workflows.
- Admin role enforcement and moderation endpoints.
- Automated tests, dependency scanning, penetration testing, and production deployment.

## Release gate
Do not describe the product as fully secure or end-to-end encrypted until the missing controls are implemented, tested, and independently reviewed. Do not use real private messages or credentials in this development environment.
