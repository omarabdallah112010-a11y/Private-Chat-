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
- AUTH_JWT_SECRET: long random secret shared only with the trusted token issuer.
- JWT_ISSUER and JWT_AUDIENCE: set expected values when the authentication service is configured to issue them.
- Provider API keys must be Cloudflare Worker secrets.
- PER_MINUTE_REQUEST_LIMIT is configurable; default is 8 requests per account per minute. Migration 0002 is required.

## Not yet implemented or verified
- Account registration, password hashing/verification, token issuance, refresh-token rotation, logout/revocation enforcement.
- Authorization-aware messaging endpoints. Every read/write must verify active conversation membership on the server.
- Client-side end-to-end encryption and key management. Use a reviewed protocol; do not invent a custom one.
- Attachment encryption, private object storage, malware/type/size validation.
- Backup encryption, restore drills, retention/deletion workflows.
- Admin role enforcement and moderation endpoints.
- Automated tests, dependency scanning, penetration testing, and production deployment.

## Release gate
Do not describe the product as fully secure or end-to-end encrypted until the missing controls are implemented, tested, and independently reviewed. Do not use real private messages or credentials in this development environment.
