# Deployment (Cloudflare, free tier)

**Not deployed.** No D1 database, R2 bucket, Worker or Access application was created, so no
deployment URL exists and none is claimed. The Cloudflare dashboard blocked sign-in in the build
environment; the owner is handling that separately. These are the exact steps.

```bash
npx wrangler login

# 1. Create the resources once
npx wrangler d1 create hindawy-ai-workspace      # copy the database_id into wrangler.jsonc
npx wrangler r2 bucket create hindawy-ai-workspace-files

# 2. Apply the schema to the remote database
npx wrangler d1 migrations apply DB --remote

# 3. Secrets (never paste these into chat or a commit)
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put OPENROUTER_API_KEY
# optional, only once those accounts have keys:
# npx wrangler secret put GROQ_API_KEY
# npx wrangler secret put CLOUDFLARE_API_TOKEN
# npx wrangler secret put CLOUDFLARE_ACCOUNT_ID
# npx wrangler secret put NVIDIA_API_KEY

# 4. Ship
npm run deploy
```

Then set `ENVIRONMENT=production`, `AUTH_MODE=access`, `PROVIDER_MODE=live`,
`ORCHESTRATOR=workflow` in `wrangler.jsonc` vars, and protect the Worker with Cloudflare Access:

1. Zero Trust -> Access -> Applications -> Add a self-hosted application for the Worker hostname.
2. Policy: allow only the owner's email.
3. Copy the application AUD tag into `CF_ACCESS_AUD` and the team domain into `CF_ACCESS_TEAM_DOMAIN`.
   The worker verifies the Access JWT against the team JWKS and refuses requests without it when
   `AUTH_MODE=access` and `ENVIRONMENT=production`.

In production the router additionally refuses every `free_trial` and `nvidia_nim_trial` endpoint.

## Alternative: owner passcode instead of Cloudflare Access

Use this when Zero Trust is not enabled on the account. It needs no dashboard app, no policy and no
billing details.

```bash
# 1. Set the owner passcode as a Worker secret (type it at the prompt; never put it in a file, a
#    commit, a message or a screenshot). Optionally add a second secret mixed into the signing key:
npx wrangler secret put OWNER_PASSCODE
npx wrangler secret put SESSION_SECRET

# 2. Switch the auth mode var and ship
#    wrangler.jsonc -> "AUTH_MODE": "passcode"
npm run deploy
```

Verify after deploy: the app shows a passcode screen, `/api/health` answers without a session,
`/api/bootstrap` answers `401`, a wrong passcode answers `401` with no cookie, the right passcode
sets `hws_session` and the workspace loads.

## Deploying with an API token instead of a browser login

If you deploy from a machine without an interactive `wrangler login`, create a token with these scopes
and export it as `CLOUDFLARE_API_TOKEN` (plus `CLOUDFLARE_ACCOUNT_ID`):

- Workers Scripts: Edit
- D1: Edit
- R2: Edit
- Workers AI: Read
- Account Settings: Read
- Access: Apps and Policies: Edit (for the Access application in front of the Worker)

Then `npx wrangler d1 migrations apply DB --remote` and `npm run deploy` work unattended.

## File storage: R2 or KV

`wrangler.jsonc` ships with both storage bindings commented out. Bind exactly one:

```bash
# KV, free with no billing details on the account
npx wrangler kv namespace create UPLOADS      # put the id in wrangler.jsonc
# or R2, which requires billing details enabled on the account
npx wrangler r2 bucket create hindawy-ai-workspace-files
```

R2 is preferred when both are bound. With neither, file routes answer `503 storage_unavailable` and
every other feature works. KV stores each object as one value, so the per-file cap is 25 MB and the
free allowance is 1 GB total.

## Deploying without R2

R2 must be enabled on the account before a bucket can exist, and Cloudflare gates that behind billing
details. If you deploy without it:

- leave the `r2_buckets` block out of `wrangler.jsonc` (or bind a bucket that does not exist and the
  deploy will fail),
- the Worker still starts, because `FILES` is optional,
- `PUT /api/uploads/:id/body`, `POST /api/uploads/complete` and `GET /api/files/:id` return
  `503 storage_unavailable`,
- everything else (briefs, runs, plans, research, references, model team) works unchanged.

## GitHub

The private repository exists and is the source of truth:

- Public documentation repository: https://github.com/Hindawy-edit/hindawy-ai-workspace
- `main` - the initial application commit.
- `build/instinct-v1` - the full feature branch; pull request #1 is open and unmerged.
- CI runs typecheck, lint, unit tests and build on push and pull request.

The quota-aware multi-provider work is committed on a local branch
(`feature/quota-aware-multi-provider-routing`) and is pushed together with the documentation update.
