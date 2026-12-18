# GitHub Actions Deployment for the Private Chat Worker

This repository now includes a manual deployment workflow at `.github/workflows/deploy-worker.yml`. It installs the project dependencies, validates the Cloudflare settings, applies all seven remote D1 migrations, uploads the authentication secret, optionally uploads the primary-admin ID, and deploys the Worker.

The workflow does not create Cloudflare resources or invent account identifiers. The owner must create the D1 database and authorize GitHub Actions first.

## 1. Create the D1 database

In the Cloudflare dashboard, create a D1 database named `private-chat-db`. Copy its actual database UUID. Do not use the placeholder in `worker/wrangler.toml`.

## 2. Prepare a Cloudflare API token

Create an account API token dedicated to this repository's deployment workflow. Grant only the access needed for:
- D1 database migrations (D1 edit access).
- Worker deployment and Worker secrets.

Cloudflare documents that deploying an existing Worker requires Workers Editor, while creating a new Worker requires Workers Admin at the Workers product scope. If `private-chat-ai` does not exist yet, either create that Worker in the dashboard first and use narrowly scoped Worker Editor access, or use the required initial creation permission and reduce it after the first deployment.

Do not use a Global API Key. Do not put the token in source code, a commit, an issue, or this chat.

## 3. Add GitHub Actions variables and secrets

Open the repository on GitHub:

**Settings → Secrets and variables → Actions**

The workflow already has the account and D1 IDs for this project as safe defaults. You may override them with repository variables named `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_D1_DATABASE_ID` if the Cloudflare resources are recreated.

Add these repository secrets:

| Name | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | A valid account-scoped Cloudflare API token with D1 edit and Workers edit permissions. Paste the token itself, without a `Bearer ` prefix. |
| `AUTH_JWT_SECRET` | A newly generated random secret of at least 32 characters. |
| `RESEND_API_KEY` | Resend API key for email verification. |

Add a repository variable named `EMAIL_FROM` containing a sender address on the verified Resend domain.

Never paste secret values into a chat or commit them to Git.

## 4. Run the deployment workflow

Open **Actions → Deploy Private Chat Worker → Run workflow** and run it on `main`.

The workflow will:
1. Validate the account ID, database UUID, API token, and JWT secret.
2. Inject the D1 UUID into the working copy of `worker/wrangler.toml` for that run only. It does not commit the ID.
3. Apply all D1 migrations remotely.
4. Deploy the Worker so it exists in the account.
5. Upload `AUTH_JWT_SECRET` and, if provided, `ADMIN_USER_ID` to the deployed Worker.

A successful GitHub Actions run means the deployment command completed. Check the deployment output for the actual `workers.dev` URL, then test `/health` and `/ready`. The `/ready` endpoint checks core API readiness (D1 connectivity and JWT configuration) and must return HTTP 200 before connecting the app. Email verification is an optional capability reported separately by `checks.emailConfigured` / `checks.emailVerificationAvailable`; new email-verified registration still requires `RESEND_API_KEY` and `EMAIL_FROM`, while existing-account login and messaging do not.

## 5. Set the primary administrator

After the Worker is deployed, open the app using its Worker URL and create the intended administrator account. In the Cloudflare D1 console, retrieve that account's internal `users.id` UUID using a read-only query. This UUID is not the public 10-digit Private ID and is not the display alias `0`.

Add the internal UUID as a GitHub Actions repository secret named `ADMIN_USER_ID`, then run **Deploy Private Chat Worker** again. The workflow will upload the secret to Cloudflare. Until this secret is configured, the API has no primary administrator.

Do not share the internal UUID or any secret in chat.

## 6. Connect the app and test

Open `app.html`, enter the deployed HTTPS Worker URL, and save the connection. Test with non-sensitive test accounts first:
- Register, log in, and log out.
- Create a direct conversation and exchange test messages.
- Create a group and verify that each member can decrypt new messages.
- Test block/unblock and the two private block-list views.
- Confirm ordinary accounts receive `403` from admin endpoints.

## Important limitations

This deployment workflow does not complete password recovery, key recovery/device migration, group membership changes and key rotation, attachments, voice notes, push notifications, calls, Android release signing, or independent security review. The APK workflow still produces a debug APK, not a production-signed release.
