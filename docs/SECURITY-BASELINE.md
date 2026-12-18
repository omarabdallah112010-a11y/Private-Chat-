# Private Chat Security Baseline

This document distinguishes controls present in source code from deployment and assurance work that remains outstanding.

## Implemented in source

- HS256 JWT signature verification, expiry checks, optional issuer/audience checks, and server-side session revocation.
- PBKDF2 password hashing with per-account random salts.
- JSON request validation and request-size limits on the API.
- Per-account minute limits and daily AI usage accounting stored in D1.
- Security event records that do not include message plaintext.
- Provider credentials read from Worker secrets, not browser code.
- CORS origin allow-list and security response headers.
- Membership checks for conversation access and server-side enforcement of account blocks.
- Server-enforced admin, moderator, and support permissions with administrative audit records.
- Encrypted message records store ciphertext, nonce, and crypto version, not a plaintext body field.

## Cryptography status

The browser client currently uses P-256 ECDH, HKDF-SHA-256, and AES-GCM to derive keys and encrypt message payloads. Private identity keys are wrapped locally with a password-derived AES-GCM key and stored in IndexedDB.

This is an initial implementation, not an independently reviewed end-to-end encryption protocol. Public identity keys are served by the same backend without signed identity certificates or a verified out-of-band identity process. A compromised or malicious server could substitute public keys. There is no encrypted key backup/recovery, device linking, verified key-change workflow, or group key rotation. Browser storage loss can make old conversations unreadable.

## Deployment requirements

- Verify the configured Cloudflare D1 database ID and ensure the database is reachable.
- Apply migrations `0001` through `0007` in order.
- Set `AUTH_JWT_SECRET` as a high-entropy Worker secret (at least 32 characters).
- Set `ADMIN_USER_ID` only after creating the intended administrator account; it must be that account's database UUID.
- Store optional AI provider keys only as Worker secrets.
- Set `ALLOWED_ORIGINS` to exact production origins.
- Deploy the Worker API to the fixed HTTPS URL already configured in the client.

Never commit secrets, account UUIDs, keystores, or passwords. Do not send them in chat.

## Not yet implemented or independently verified

- Password recovery, email change/reverification, and session/device management UI.
- Key backup/recovery, multi-device support, signed identity verification, and group key rotation.
- Attachments and private object storage with upload validation.
- Realtime delivery, push notifications, and call infrastructure.
- Automated API authorization tests, dependency vulnerability review, penetration testing, and independent cryptographic review.
- Production deployment, backup/restore drills, retention/deletion verification, and incident response.

## Release gate

A successful debug APK build is not a security assessment. Do not describe the product as fully secure, production-ready, or independently verified end-to-end encrypted. Use test accounts and non-sensitive test messages until deployment and security review are complete.
