# Private Chat Worker

Cloudflare Worker backend for the Private Chat development application. GitHub Pages hosts the static website only; it does not run this API.

## Implemented API foundations

- Registration, username/Private ID login, profile lookup, logout, PBKDF2 password hashing, and revocable HS256 sessions.
- Private IDs currently start at two digits and grow a digit at a time as each length fills up (temporary, see PRIVATE_ID_START_LENGTH in src/index.js). private_id_registry records every issued ID so an ID is never reused; validation accepts 2 to 10 digits so every existing account keeps resolving.
- Direct and group conversation creation, membership-scoped message send/list, and read cursors.
- Account-private block lists, block/unblock, block enforcement for direct messages, and message reporting.
- P-256 ECDH public identity-key registration and lookup; encrypted group-key envelope storage and retrieval.
- Browser messenger at /app.html, using Web Crypto API for AES-GCM message encryption and a password-wrapped local private identity key.
- Server-enforced admin, moderator, and support roles, user search, report review, account block/disable controls, and administrative audit log.
- Private Chat AI endpoint with provider fallback and account quotas.

## Database migrations

Apply in numeric order with Wrangler:

1. 0001_ai_usage.sql
2. 0002_security_and_messaging.sql
3. 0003_auth_constraints.sql
4. 0004_conversation_metadata.sql
5. 0005_identity_and_group_keys.sql
6. 0006_admin_roles_and_audit.sql
7. 0007_email_verification.sql
8. 0008_admin_message_archive.sql
9. 0009_private_id_registry.sql
10. 0010_message_reply.sql
11. 0011_message_reactions.sql
12. 0012_message_deletion.sql
13. 0013_typing_state.sql
14. 0014_media_attachments.sql
15. 0015_push_devices.sql
16. 0016_voice_calls.sql
17. 0017_statuses.sql
18. 0018_conversation_preferences.sql

The message table stores ciphertext, nonce, and crypto version only. The server does not receive plaintext message bodies. A status (24 hour story) is encrypted once with a per-status key that is wrapped for each contact, for the author and for the admin archive; deleting a status hides it for everyone and keeps the admin copy, the same way delete-for-everyone works for messages.

## API setup

1. Create a Cloudflare D1 database named private-chat-db.
2. Set its actual ID in worker/wrangler.toml.
3. Apply migrations with npm run db:migrate:remote.
4. Configure Worker secrets. At minimum:
   - AUTH_JWT_SECRET: random secret with at least 32 characters.
   - ADMIN_EMAIL: the verified email address of the primary administrator account. The Worker maps that verified account to Admin ID 0; ordinary users cannot assign themselves this identity.
   - Add GitHub Actions secrets `GEMINI_API_KEY` (primary) and `GROQ_API_KEY` (fallback). Optional `OPENROUTER_API_KEY` is a further fallback. The deployment workflow transfers these as Cloudflare Worker secrets without printing their values. Never put provider keys in browser JavaScript or commit them.
5. Set ALLOWED_ORIGINS to the exact production website origin. The checked-in configuration allows the GitHub Pages origin and Capacitor Android's `https://localhost` origin.
6. Deploy with npm run deploy:worker.
7. Open app.html. The production Worker URL is built into the app; users do not need to enter a server address.

Never commit API keys, JWT secrets, or the admin account UUID to public source files. Do not send secrets in chat.

## Health and readiness

- GET `/health` confirms the Worker process responds.
- GET `/ready` checks the D1 binding, D1 connectivity, and JWT secret configuration. It returns HTTP 503 until those dependencies are ready.

## Authentication and account keys

- POST /v1/auth/register
- POST /v1/auth/login
- GET /v1/auth/me
- POST /v1/auth/logout
- POST /v1/me/key (idempotent publication; conflicting key changes are rejected)
- GET /v1/users/{privateId}/key
- GET /v1/users/keys?ids=... (bulk public-key lookup for group setup)

The client creates a P-256 ECDH key pair. The private JWK is encrypted locally using an AES-GCM key derived from the account password with PBKDF2 and stored in IndexedDB. Only the public JWK is uploaded.

Recovery limitation: there is no encrypted key backup, device migration, verified key-change flow, or multi-device sync. If the browser's local data is lost, previously encrypted messages may no longer be readable. Do not clear browser storage after using the app.

## Messaging

- POST /v1/conversations/direct
- POST /v1/conversations/group
- GET /v1/conversations
- POST /v1/conversations/{id}/messages
- GET /v1/conversations/{id}/messages (page back with ?before=<createdAt>&beforeId=<messageId>)
- POST /v1/users/{privateId}/block and DELETE to unblock
- GET /v1/blocks
- POST /v1/reports/messages
- POST /v1/conversations/{id}/key-envelope
- POST /v1/conversations/{id}/key-envelopes (atomic bulk envelope storage)
- GET /v1/conversations/{id}/key-envelope
- GET /v1/conversations/{id}/members (member roster, members only)

Direct-message keys are derived client-side using ECDH and HKDF. Group keys are generated by the group creator and wrapped separately for members using ECDH-derived AES-GCM keys. The Worker stores opaque ciphertext and encrypted key envelopes.

## Admin and moderation

The primary administrator is selected by the ADMIN_EMAIL Worker secret, which must match a verified account email. The UI and direct-chat lookup label that account Admin ID 0; the database account UUID is never chosen by a user. The UI and direct-chat lookup label that account Admin ID 0; the database account UUID is never chosen by a user.

- GET /v1/admin/me
- GET /v1/admin/users?q=...
- GET /v1/admin/reports
- POST /v1/admin/reports/{id}/status
- POST /v1/admin/users/{privateId}/block
- POST /v1/admin/users/{privateId}/disable and DELETE to enable
- POST /v1/admin/users/{privateId}/role with moderator or support
- GET /v1/admin/audit (primary admin only)
- GET /v1/admin/conversations (primary admin only)
- POST /v1/admin/conversations/{id}/messages with a required access reason (primary admin only)

The primary admin can assign moderator/support roles. Moderators can review reports and block/disable accounts. Support can search accounts and view reports. Role checks are performed in the Worker, not by hiding UI buttons. Admin actions are written to an audit log. The primary admin account cannot be blocked or disabled through these user-management endpoints.

The primary administrator can review new messages through an administrator-only archive. Each message carries a second ciphertext encrypted to the primary administrator's published P-256 public key; the Worker never receives plaintext or the administrator's private key.
Reading an archived conversation requires a reason and writes an admin_message_access event to the administrative audit log. Messages sent before the archive feature is enabled cannot be decrypted retroactively.
The admin interface never returns passwords, session tokens, private identity keys, or plaintext message bodies from the normal messaging API.

## Important security boundaries

This is an initial cryptographic implementation, not a reviewed Signal-style protocol. ECDH public keys are currently served from the same backend without signed identity certificates or a verified key-change workflow; a compromised or malicious server could substitute public keys. The app does not yet show a verified safety-number comparison. Group membership changes and key rotation are not implemented. Browser-side keys are not hardware-backed.

The application has not undergone independent cryptographic review, penetration testing, abuse testing, or production security certification. Do not use it for highly sensitive communications until those reviews and recovery controls exist.

## Still outstanding

- Cloudflare D1 creation, Worker secrets, remote migrations, and Worker deployment.
- Real API URL configuration and live integration testing.
- Encrypted key backup/recovery and device linking.
- Group member management, group key rotation, leaving/deleting conversations.
- Delivery/read indicators, attachments, voice notes, push notifications, voice/video calls.
- Password recovery, email change/reverification, and session/device management UI.
- Admin group-management tools and richer moderation workflow.
- Android native release signing, APK installation testing, and release distribution.
- Independent security and cryptographic review.

The Android build workflow currently produces a debug wrapper APK; it is not a production-signed release.
