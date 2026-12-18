# Cloudflare setup for Private Chat

This guide connects the existing GitHub Actions deployment workflow to Cloudflare without sharing account login details in chat.

## 1. Create the D1 database

In the intended Cloudflare account, create a D1 database named `private-chat-db`.
Copy its database UUID and the account ID. Do not put either value in source code.

## 2. Create a narrowly scoped API token

Create an account API token for the Private Chat deployment. Select only the required account and permissions:

- **D1: Edit** — required to apply the remote database migrations.
- **Workers Scripts: Edit** (or the current **Workers Editor** role) — required to deploy/update the Worker and set its secrets.
- **Account Settings: Read** — include only if Wrangler reports that account metadata access is required.

Scope the token to the one Cloudflare account that hosts Private Chat. Do not use the Global API Key and do not grant unrelated Zone, DNS, billing, R2, KV, or user-management permissions.

**First deployment note:** Cloudflare's current authorization guidance says creating a brand-new Worker requires Workers product-level Admin; Editor is sufficient for an existing Worker. If the Worker `private-chat-ai` does not exist yet, either create that Worker in the dashboard first, or use a temporary account-scoped token with Workers Admin for the first deployment only. Then replace the GitHub token with an Editor-scoped token and revoke the temporary token. Keep D1 Edit for migrations.

## 3. Add GitHub Actions variables

Open the repository:
`omarabdallah112010-a11y/Private-Chat-`

Go to **Settings → Secrets and variables → Actions → Variables** and add:

| Name | Value |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | The 32-character Cloudflare Account ID |
| `CLOUDFLARE_D1_DATABASE_ID` | The UUID of `private-chat-db` |

## 4. Add GitHub Actions secrets

Under **Settings → Secrets and variables → Actions → Secrets**, add:

| Name | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | The scoped API token created above |
| `AUTH_JWT_SECRET` | A newly generated random secret of at least 32 characters |

Do not send these values in chat, commit them to the repository, or put them in a screenshot. The Android signing secrets are separate and should remain unchanged.

## 5. Run deployment

Open **Actions → Deploy Private Chat Worker → Run workflow** on the `main` branch.

The workflow validates the IDs and secret, applies D1 migrations, deploys `private-chat-ai`, and configures `AUTH_JWT_SECRET`. It can optionally configure `ADMIN_USER_ID` later, after the intended administrator account exists and its database user UUID has been verified.

## Important

A successful deployment run only means the Worker and migrations deployed. It does not by itself prove that the messaging service is production-ready or independently security-reviewed. Test the deployed API and app before inviting users.


## Optional: direct ChatGPT connection through Cloudflare MCP

Cloudflare operates an official remote MCP server at:

`https://mcp.cloudflare.com/mcp`

This is Cloudflare's hosted integration; you do **not** need to build or host a separate MCP server for Cloudflare.

**ChatGPT availability limitation:** OpenAI's current Help Center says custom MCP server connections in ChatGPT are available on Business and Enterprise/Edu workspaces, through ChatGPT on the web. They are not available on a Free account or from the ChatGPT mobile app. Therefore this option cannot currently connect this project's Cloudflare account to the user's present ChatGPT Free account.

If an eligible, authorized workspace is available in the future:
1. Open ChatGPT on the web and go to **Plugins**.
2. Choose **Add custom MCP server**.
3. Use the server URL above.
4. Complete Cloudflare's OAuth authorization and grant only the account/product permissions needed for this project.
5. Review the available tools and permissions before enabling or using write actions.

Do not paste Cloudflare passwords, API tokens, or OAuth secrets into a ChatGPT message. For the current account, use the GitHub Actions deployment workflow in sections 1–5 instead.
