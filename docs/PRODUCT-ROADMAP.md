# Private Chat — Product Roadmap

## Current repository status

This repository currently contains a static product website (HTML, CSS, JavaScript). It is not yet the Android messaging application and does not currently contain user accounts, realtime messaging, media storage, or a production authentication service.

## Delivery sequence

### Phase 1 — AI backend foundation
- Cloudflare Worker API.
- Provider fallback adapters.
- D1 usage accounting.
- JWT authentication boundary.
- Secret handling and request validation.

### Phase 2 — Identity and account security
- Registration/login and session lifecycle.
- Private ID assignment.
- Server-side authorization on every private resource.
- Account recovery and device/session management.

### Phase 3 — Messaging core
- One-to-one conversations.
- Realtime message delivery.
- Message persistence, pagination, read/delivery state.
- Block/report and admin moderation enforced server-side.

### Phase 4 — Groups and media
- Group membership and roles.
- Image/file uploads with private access rules.
- Voice-message recording and playback.
- Upload validation, limits, and abuse protection.

### Phase 5 — Android client
- Responsive web client first, then Android packaging or a native Android client.
- Push notifications and deep links.
- Accessibility, localization, and offline behavior.

### Phase 6 — Security and launch readiness
- Threat modeling and security review.
- End-to-end encryption design and independent review before making any E2EE claims.
- Backups, monitoring, rate limits, privacy policy, and operational testing.

## Product principles

- Never expose provider credentials in client-side code.
- Enforce authorization on the server, not only in the interface.
- Do not claim end-to-end encryption until it is implemented and independently reviewed.
- Keep user messages out of diagnostic logs by default.
- Build in small reviewable milestones and preserve the original main branch.
