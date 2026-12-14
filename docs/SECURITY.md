# Security

## Identity

- Production uses Cloudflare Access. `src/worker/lib/auth.ts` verifies the `CF-Access-Jwt-Assertion`
  (or the `CF_Authorization` cookie) against the team's JWKS, checks issuer, audience and expiry.
- The development bypass only applies when `AUTH_MODE=dev` **and** `ENVIRONMENT` is not `production`;
  a production boot with `AUTH_MODE=dev` refuses to authenticate anyone.

### Owner passcode mode (`AUTH_MODE=passcode`)

An alternative to Cloudflare Access for deployments where Zero Trust is not enabled. It needs no
dashboard setup and no billing details: one Worker secret, one login screen.

- `OWNER_PASSCODE` is a Worker secret. It is compared against the submitted passcode by comparing
  SHA-256 digests, so the comparison does not leak length or prefix. It is never logged, never
  returned in a response, and never written to the audit trail.
- A correct passcode returns an HMAC-SHA256 signed session token in an `HttpOnly; Secure;
  SameSite=Lax; Path=/` cookie (`hws_session`), valid for 14 days. The signing key is derived from
  `SESSION_SECRET` when set, otherwise from the passcode itself.
- Every `/api/*` route except `/api/health`, `/api/auth/login`, `/api/auth/logout` and
  `/api/auth/session` refuses a request without a valid session (`401 unauthorized`).
- The WebSocket handshake at `/ws/conversations/:id` runs the same check before it touches the
  Durable Object, so an unauthenticated socket is refused at the edge of the Worker.
- Wrong passcodes answer one generic message (`That passcode is not correct`) with no hint and no
  echo, and no cookie is set.
- Rotating `OWNER_PASSCODE` (or `SESSION_SECRET`) invalidates every existing session, because the
  signing key changes.

## Transport and headers

- CSP, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`,
  `Permissions-Policy` and `Cross-Origin-Opener-Policy` are set by the worker middleware and also
  applied to asset responses, so the HTML document and the API share one policy.
- CORS: a request with an `Origin` that does not match the host is refused. There is no permissive
  wildcard anywhere.

## Data

- Every query is parameterised through `src/worker/db.ts`.
- Uploads: the browser never sees R2 credentials. It presigns a row, PUTs bytes to the Worker, and the
  Worker checks the declared MIME against the real file signature (PNG, JPEG, GIF, WebP, PDF, MP4,
  QuickTime, WebM, text) before storing. Size cap 25 MB. Downloads stream back through the Worker.
- R2 stays private; there are no public bucket URLs.

## Secrets

- Keys are read from `env` only, never logged, never returned by an endpoint. `/api/providers/health`
  returns booleans (`configured.openrouter`), never values.
- `.dev.vars`, `.env` and `.wrangler/` are git-ignored.

## Actions and audit

- Mutations (project, conversation, message, run, agent edit, reference, moodboard, upload, research
  search, model test, WebSocket connect) write an `audit_events` row with actor, action, target and
  detail. `/api/audit` exposes the recent trail to the owner.

## Threat notes

- The planner is a model: its output is treated as untrusted and validated before execution.
- Research content is data. Titles and snippets are stored and displayed as text, never executed, and
  a source is only marked `verified` after a real HTTP fetch in live mode.
- Rate limits: 30 runs per conversation per hour, per-provider daily/minute caps, and a per-run cap of
  16 model calls and 8 plan tasks.
