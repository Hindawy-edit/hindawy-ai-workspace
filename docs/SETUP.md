# Setup

## Requirements

- Node 20+ (developed on Node 22), npm.
- No Cloudflare account needed for local development.

## Local

```bash
npm install
npx wrangler d1 migrations apply DB --local
npm run dev
```

Open the printed URL. The first boot seeds one demo project, one demo conversation and nine agents.

Optional local overrides live in `.dev.vars` (copy `.dev.vars.example`). Never commit that file.

## Environment variables

| Name | Where | Meaning |
| --- | --- | --- |
| `ENVIRONMENT` | wrangler var | `development` or `production`; production refuses the dev auth bypass |
| `AUTH_MODE` | wrangler var | `dev` (local identity), `access` (Cloudflare Access JWT) or `passcode` (owner passcode + signed session cookie) |
| `PROVIDER_MODE` | wrangler var | `mock` (fixture, no network) or `live` |
| `FREE_ONLY` | wrangler var | must stay `true` for this product |
| `ORCHESTRATOR` | wrangler var | `inline` (dev) or `workflow` (production) |
| `APP_NAME` | wrangler var | display name |
| `OPENROUTER_API_KEY` | Worker secret | free-variant model access |
| `GEMINI_API_KEY` | Worker secret | Gemini free tier access |
| `TAVILY_API_KEY` | Worker secret | live web search |
| `CF_ACCESS_AUD` / `CF_ACCESS_TEAM_DOMAIN` | Worker vars | Cloudflare Access JWT verification |
| `OWNER_PASSCODE` | Worker secret | the owner's workspace passcode when `AUTH_MODE=passcode` |
| `SESSION_SECRET` | Worker secret | optional extra secret mixed into the session signing key |

Set secrets with `npx wrangler secret put NAME` (or the dashboard). Never put a key in a message,
an issue, a commit, or a screenshot.
