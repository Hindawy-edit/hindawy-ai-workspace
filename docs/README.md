# Documentation index

Start here, in this order:

| Document | What it answers |
| --- | --- |
| `ARCHITECTURE.md` | How a request becomes an answer: request path, layers, failure behaviour |
| `MODEL_TEAM_ARCHITECTURE.md` | What each agent does and how the team is wired |
| `MODEL_PROVIDERS.md` | Providers, protocols, billing status, live verification results |
| `ROLE_FALLBACK_MATRIX.md` | Which model answers when an agent's first choice is spent |
| `DATA_MODEL.md` | Tables, relations and why they are shaped that way |
| `SECURITY.md` | Auth, transport headers, uploads, secrets handling, audit trail |
| `TESTING.md` | What each test command covers and what it does not |
| `SETUP.md` | Local setup |
| `DEPLOYMENT.md` | Deploying to a Cloudflare account, and what changes without R2 |
| `KNOWN_LIMITATIONS.md` | What this build does not do or does not prove |
| `decisions/` | Architecture decision records |

## Build reports

The rest of this folder is the phase-by-phase record kept while the project was built, in the order
it was done. They are included because they show the evidence behind the claims, not because a reader
needs them:

- `PHASE1_TOKEN_ACCOUNTING_REPORT.md`, `PHASE2_ROLE_CHAINS_REPORT.md`, `PHASE3_QUOTA_POLICY_REPORT.md`,
  `PHASE4_USAGE_UI_REPORT.md`, `PHASE5_INTEGRATION_TESTS_REPORT.md`, `PHASE6_FINAL_DELIVERY_REPORT.md`
- `CHANGE_2_5_AMENDED_REPORT.md`, `REPORT_SIXTH_CHANGE_ORDER.md`, `FAILOVER_TEST_REPORT.md`,
  `FREEMODEL_QUOTA_REPORT.md`, `ARABIC_QUALIFICATION_REPORT.md`, `DATABASE_MIGRATION_REPORT.md`
- `PROMPT_ACCOUNTING.md`, `RESEARCH_AND_REFERENCES.md`, `FREE_TIER_LIMITS.md`, `PR_BODY.md`, `AGENTS.md`

## Screenshots

`docs/screenshots/` holds fifteen captures of the running app, taken from a local dev server with the
fixture provider: no real model output and no personal data.
