# Cloudflare Deployment Checklist

This guide prepares the Cloudflare backend. Deployment requires access to the project owner's Cloudflare account; repository access alone cannot create the account resources or configure account secrets.

## 1. Create D1

From the repository root, install dependencies and create the database:

```bash
npm install
npx wrangler login
npx wrangler d1 create private-chat-db
```

Copy the database UUID returned by Wrangler into `worker/wrangler.toml`, replacing `REPLACE_WITH_D1_DATABASE_ID`. Do not use a made-up value.

## 2. Apply all migrations

```bash
npm run db:migrate:remote
```

The command applies the seven SQL migrations in `worker/migrations/`. Confirm the command completes successfully before deploying.

## 3. Configure Worker secrets

Run these commands locally in a trusted terminal. The secret values are entered interactively and must never be committed to Git:

```bash
npx wrangler secret put AUTH_JWT_SECRET --config worker/wrangler.toml
npx wrangler secret put ADMIN_USER_ID --config worker/wrangler.toml
```

For `AUTH_JWT_SECRET`, use a newly generated high-entropy secret with at least 32 characters. For `ADMIN_USER_ID`, first register the intended administrator account, then obtain its database `users.id` UUID using a private, authenticated database workflow. Do not use the visible Private ID; Admin ID 0 is only the public display alias.

Optional AI provider secrets can be configured only if those AI providers are enabled:

```bash
npx wrangler secret put GROQ_API_KEY --config worker/wrangler.toml
npx wrangler secret put GEMINI_API_KEY --config worker/wrangler.toml
npx wrangler secret put OPENROUTER_API_KEY --config worker/wrangler.toml
```

Never paste these values into chat or save them in source files.

## 4. Configure email verification

New account registration sends a six-digit, ten-minute verification code through Resend. First verify a sending domain in Resend, then configure the Worker:

```bash
npx wrangler secret put RESEND_API_KEY --config worker/wrangler.toml
npx wrangler secret put EMAIL_FROM --config worker/wrangler.toml
```

For `EMAIL_FROM`, enter a sender address on the verified domain (for example, `Private Chat <no-reply@example.com>`). Never commit the Resend API key. The `/ready` endpoint also checks that both email settings exist. Existing accounts remain usable; only new registrations require email verification.

## 5. Deploy the Worker

```bash
npm run deploy:worker
```

Wrangler prints the deployed HTTPS Worker URL. Open these endpoints:

- `/health`: confirms the Worker process responds.
- `/ready`: checks the D1 binding, D1 connectivity, and JWT secret configuration. It returns HTTP 503 until those dependencies are ready.

## 6. Connect the app

Open the deployed GitHub Pages site and go to `app.html`. The Worker URL is configured in the app source; users do not enter it. The Worker CORS allow-list includes the GitHub Pages origin and Capacitor's `https://localhost` origin for the Android WebView.

## 7. Verify with test accounts

Use non-sensitive test accounts only. Verify registration, login, logout, direct chats, group creation, message encryption/decryption, block/unblock, reports, and admin authorization. Confirm ordinary accounts cannot access admin endpoints.

## Production limitations

A successful deployment does not complete key recovery, device linking, signed identity verification, group key rotation, attachments, voice notes, push notifications, calls, release signing, or independent security review. The debug APK is for testing only.
