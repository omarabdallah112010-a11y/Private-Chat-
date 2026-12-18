# Private Chat — Product Roadmap

## Current implementation status

The repository contains a responsive website, a browser-based messenger client in `app.html`, a Cloudflare Worker API in `worker/src/index.js`, seven D1 migrations, and a Capacitor Android wrapper.

The GitHub Actions workflow has successfully built an installable **debug APK**. This confirms the Android packaging pipeline, not production readiness. The client has a fixed Worker URL, but the currently reachable Worker deployment is still the starter response rather than this repository's API. The D1 database ID is configured in source; remote migrations and deployment have not yet been confirmed successful.

## Implemented in source

- Account registration and login using PBKDF2 password hashing and revocable server-side sessions.
- Private IDs and profile lookup.
- Direct and group conversation creation and encrypted message persistence.
- Account-private block lists and message reports.
- P-256 ECDH/HKDF/AES-GCM client-side encryption foundation.
- Server-enforced admin, moderator, and support roles with audit logging.
- Browser messenger UI and Capacitor Android packaging.
- SQLite migration smoke checks and JavaScript syntax checks in CI.

## Remaining delivery phases

### 1. Live service deployment
- Verify the existing Cloudflare D1 database and apply all seven migrations remotely.
- Configure the Cloudflare deployment token, AUTH_JWT_SECRET, and email sender credentials.
- Deploy the Worker API to the fixed production URL; the app does not ask users to enter a server URL.
- Run live API integration tests using test accounts only.

### 2. Account and messaging completeness
- Password recovery, email change/reverification, and session/device management.
- Session/device management and secure key recovery.
- Group member management, leaving/deleting groups, and group key rotation.
- Message delivery/read state, pagination UX, and realtime updates.
- Attachments, voice notes, push notifications, and calls.

### 3. Android release
- Test the debug APK on supported Android versions and screen sizes.
- Configure protected release signing outside the repository.
- Build and verify a signed release APK/AAB.
- Publish a privacy notice, support channel, and release instructions.

### 4. Security and launch readiness
- Threat model and independent cryptographic review.
- API authorization, abuse, and penetration testing.
- Backup/restore and data deletion drills.
- Monitoring, dependency review, and operational incident procedures.

## Product principles

- Never expose provider credentials or signing keys in client-side code or Git.
- Enforce authorization on the server, not only in the interface.
- Describe the current cryptography as an initial encryption implementation, not a reviewed Signal-style protocol.
- Do not claim production readiness or guaranteed safety before independent review and live testing.
- Preserve existing features and make changes in small, reviewable commits.
