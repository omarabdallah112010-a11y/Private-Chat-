# Private Chat — Product Roadmap

## Current implementation status

The repository contains a responsive website, a browser-based messenger client in `app.html`, a Cloudflare Worker API in `worker/src/index.js`, seven D1 migrations, and a Capacitor Android wrapper.

The GitHub Actions workflow has successfully built an installable **debug APK**. This confirms the Android packaging pipeline, not production readiness. The API and D1 database have not been deployed to a live Cloudflare environment in this repository, and the client still requires a deployed Worker URL.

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
- Create Cloudflare D1 and replace the database ID placeholder.
- Configure strong Worker secrets and the production origin allow-list.
- Apply all seven migrations to the remote database.
- Deploy the Worker and configure its HTTPS URL in the app.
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
