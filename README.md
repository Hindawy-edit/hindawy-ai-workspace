# HINDAWY AI WORKSPACE

**One brief in. One cited answer out: planned, researched and reviewed by a team of eight AI agents that run on free-tier models only.**

[![CI](https://github.com/Hindawy-edit/hindawy-ai-workspace/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Hindawy-edit/hindawy-ai-workspace/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/)
[![Model cost](https://img.shields.io/badge/model%20cost-%240%20by%20design-brightgreen)](#free-tier-only-is-enforced-in-code)

![HINDAWY AI WORKSPACE](docs/screenshots/01-workspace-dark.png)

A personal multi-model AI workspace: React SPA + Cloudflare Workers + D1 + Durable Objects. You send one brief. A **Chief Planner** splits it into tasks, two **Researchers** gather real sources, a **Graphic Design Analyst** and a **Motion Design Analyst** read the images and video frames you supply, an **Independent Reviewer** reviews the work blind, and a **Final Synthesizer** returns one answer with its source links. Every run exposes its plan, each agent's activity and a full event timeline.

Built and maintained by **Abdulrhman Hindawy** ([@Hindawy-edit](https://github.com/Hindawy-edit)), who is the project's owner and main maintainer.

**Jump to:** [Why it's interesting](#why-its-interesting) · [Run it locally in two commands](#quick-start-no-keys-needed) · [How a run works](#how-a-run-works) · [Docs index](docs/README.md)

---

## Why it's interesting

- **A router that refuses to spend money.** Every model call must hit an endpoint whose free entitlement was verified by a real call through the app. `FREE_ONLY=true` refuses anything else, and there is no paid fallback: when a free quota is spent the run fails with `quota_exhausted` instead of quietly spending. The whole project runs at $0 by design, and that rule lives in code, not in a README.
- **Two-level model registry.** A **canonical model** (one identity per model) and **provider endpoints** (one row per provider serving it, each with its own billing status, quota, modalities and data-use policy). Routing is quota-aware and capability-aware, so the same model can be served by several providers and fail over when one runs dry.
- **A reviewer that cannot see who wrote what.** The independent review step reads the work blind, and a run gets at most two revision cycles before it has to ship.
- **Answers carry their evidence.** Research must cite a source URL that was actually observed. A detail the source does not confirm comes back as `null` with the gap named, rather than filled in.
- **The team is data, not code.** Agents, prompts and routing live in SQL migrations and are editable in Agent Studio, with prompt edits creating a new version.
- **It boots with no keys and no network.** `PROVIDER_MODE=mock` + `AUTH_MODE=dev` + `FREE_ONLY=true` runs the whole app locally in two commands, and every mock answer is labelled "fixture provider" so it can never be mistaken for real model output. All fifteen screenshots in `docs/screenshots/` were captured that way.
- **Bilingual by design.** Full Arabic RTL alongside English, dark and light themes, mobile layout.

| | |
| --- | --- |
| ![Agent Studio](docs/screenshots/05-agent-studio.png) | ![Model team](docs/screenshots/15-model-team.png) |
| Agent Studio: the team is data, prompts are versioned | Model team: one model identity, every free provider wired behind it |

---

## بالعربي

**إيه ده؟** شات واحد بتحط فيه بريف، وفريق من الوكلاء بيشتغل عليه: مخطط بيقسّم الشغل لمهام، باحث بيجيب مصادر حقيقية، محلل تصميم ومحلل موشن بيقروا الصور ولقطات الفيديو، مراجع مستقل بيقرأ الشغل من غير ما يشوف مين كتبه، وفي الآخر مُجمِّع بيطلع إجابة واحدة بمراجعها. كل تشغيل بيبان فيه الخطة ونشاط كل وكيل وخط زمني كامل للأحداث.

**مين اللي بناه؟** أنا **عبدالرحمن هنداوي (Abdulrhman Hindawy)** — صاحب المشروع والمطوّر الأساسي فيه (main maintainer). المواصفات وملفات التغييرات والكود كله جاي من الشغل ده، وبدأ في ٦ ديسمبر ٢٠٢٦.

**ليه معمول كده؟**
- **مجاني بالكامل:** كل استدعاء موديل لازم يكون endpoint متأكد إنه مجاني. لو الحصة خلصت، التشغيل بيفشل برسالة `quota_exhausted` بدل ما يصرف فلوس في الخفاء. مفيش أي fallback مدفوع.
- **مفيش اختراع:** أي بحث لازم يجيب رابط المصدر اللي اتشاف فعلًا؛ اللي مش متأكد منه بيرجع null ومكتوب إنه ناقص.
- **كل حاجة معلّمة:** ردود وضع العرض (mock) عليها شارة "fixture provider" ومستحيل تتشبه برد موديل حقيقي.
- **فريق الوكلاء بيانات مش كود:** موجود في `migrations/` وبيتعدل من Agent Studio.

**حالته:** المشروع تجربة شخصية شغالة على حساب Cloudflare خاص بيا، مفيهوش بيانات عملاء ولا بيانات حقيقية لأي حد. النسخة اللي هنا هي الكود موثّق ومظّف، والرابط الحقيقي للتطبيق خاص ومش منشور هنا.

**التشغيل محليًا بدون أي مفاتيح:**
```bash
npm install
npx wrangler d1 migrations apply DB --local
npm run dev            # http://localhost:5173
```
بيشتغل على `PROVIDER_MODE=mock` و`AUTH_MODE=dev` و`FREE_ONLY=true`، يعني كله بيشتغل بدون نت ولا مفاتيح. المفاتيح الحقيقية بتتحط كـ Worker secrets على Cloudflare، و`.dev.vars` مستبعد من git، ومفيش أي مفتاح مرفوع في الريبو.

**الاختبارات:** `npm test` (Vitest) و`npm run test:e2e` (اختبارات HTTP على Workers runtime محلي حقيقي) و`npm run typecheck` و`npm run lint` و`npm run build`.

---

## English

### What it is

One chat, one brief, one answer with sources. A team of agents works the brief: a **Chief Planner** splits it into tasks, a **Creative Researcher** and a **General Researcher** gather real sources, a **Graphic Design Analyst** and a **Motion Design Analyst** read supplied images and video frames, an **Independent Reviewer** reviews the work blind, and a **Final Synthesizer** returns a single answer with its source links. Every run exposes its plan, each agent's activity and a full event timeline.

It is a personal experiment by **Abdulrhman Hindawy**, who is the project's **main maintainer**: the specification, the change orders and the code all come from this project. It is not a product, and nothing here claims to be.

### Free tier only is enforced in code

Every model call must hit a verified $0 endpoint. `FREE_ONLY=true` refuses anything else, and there is no paid fallback: when a free quota is spent the run fails with `quota_exhausted` instead of quietly spending money.

### Design rules

- **Free tier only.** See above; the guard sits in the provider adapter, not in configuration.
- **Nothing invented.** Research answers must cite an observed source URL. A detail the source does not confirm is returned as null, with the gap named.
- **Everything labelled.** Mock answers carry a "fixture provider" badge, estimated easing values are called estimates, and a planner output that fails validation is replaced by a deterministic fallback plan that says so.
- **Agents are data.** The team lives in SQL migrations and is editable in Agent Studio, not hard-coded in the engine.

### How a run works

```
POST /api/messages
  -> validate (Zod), idempotency key, per-conversation rate limit, refuse a second concurrent run
  -> planner: plan, validated or replaced by a deterministic fallback plan
  -> execute tasks with bounded concurrency, per-task retries, isolated failures
  -> blind independent review, at most two revision cycles
  -> synthesize one answer with source links
  -> stream every event over /ws/conversations/:id (Durable Object, replay on reconnect)
```

### Architecture

| Layer | What lives there |
| --- | --- |
| `src/shared/` | Types and Zod schemas shared by worker and UI: one contract, both sides |
| `src/worker/routes/` | HTTP surface: validate, authorise, delegate, audit |
| `src/worker/agents/` | Planning, context assembly, model calls, engine, review, synthesis, delivery |
| `src/worker/providers/` | Gemini, OpenRouter, Groq, Workers AI, NVIDIA trial and the fixture provider behind one adapter |
| `src/worker/research/` | Search, extraction, URL normalisation, de-duplication, verification |
| `src/worker/durable/runRoom.ts` | One Durable Object per conversation, hibernating WebSockets |
| `src/web/` | React SPA: dark and light themes, Arabic RTL, live run events |
| `migrations/` | D1 schema and the seeded agent team |

The model registry has two levels on purpose: a **canonical model** (one identity per model) and **provider endpoints** (one row per provider that serves it, with its own billing status, quota, modalities and data-use policy). Routing is quota-aware and capability-aware, and it never selects an endpoint whose free entitlement is not verified.

### Models and providers

| Provider | Protocol | Status |
| --- | --- | --- |
| Google Gemini | `generateContent` | free tier |
| OpenRouter | OpenAI-compatible | `:free` variants only |
| Groq | OpenAI-compatible | free tier |
| Cloudflare Workers AI | Workers AI | shared daily allowance |
| NVIDIA NIM | OpenAI-compatible | trial only, blocked from production routing in code |
| Fixture (`mock`) | deterministic | no network, no key, labelled everywhere |
| Tavily | search and extract | free monthly search allowance |

Endpoints are promoted to `free_active` only by a real call through the app. On 7 December 2026 that included Gemini 3.5 Flash Lite and six OpenRouter `:free` endpoints; `docs/MODEL_PROVIDERS.md` lists the exact ids, timings and the endpoints that failed and stayed disabled.

### Screens

| | |
| --- | --- |
| ![Arabic RTL](docs/screenshots/13-workspace-arabic-rtl.png) | ![Usage and quotas](docs/screenshots/11-usage.png) |
| Arabic RTL workspace | Usage and quotas per provider |
| ![Research](docs/screenshots/08-research.png) | ![Mobile](docs/screenshots/14-mobile-workspace.png) |
| Research runs and their sources | Mobile workspace |

All fifteen screenshots in `docs/screenshots/` were captured from a local dev server running the fixture provider, so they show the real UI with no real model output and no personal data.

### Quick start (no keys needed)

```bash
npm install
npx wrangler d1 migrations apply DB --local
npm run dev            # http://localhost:5173
```

The app boots in `PROVIDER_MODE=mock`, `AUTH_MODE=dev` and `FREE_ONLY=true`: every model answer in that mode is stored with `provider_mode=mock` and rendered with a "fixture provider" badge, so it can never be mistaken for live model output.

Real keys are Cloudflare Worker secrets (`npx wrangler secret put <NAME>`), never values in the repository. `.dev.vars`, `.env*` and `.wrangler/` are git-ignored, and `.env.example` / `.dev.vars.example` contain placeholder names only.

### Tests

```bash
npm run typecheck      # tsc for the app and the worker
npm run lint           # ESLint, zero warnings allowed
npm test               # Vitest unit suite
npm run test:e2e       # HTTP integration suite against the real local Workers runtime
npm run build          # production build into dist/
```

`docs/TESTING.md` says exactly what each command covers. CI runs typecheck, lint, the unit suite and the build on every push (`.github/workflows/ci.yml`).

### Documentation

- `docs/ARCHITECTURE.md` - request path, layers, failure behaviour
- `docs/MODEL_TEAM_ARCHITECTURE.md`, `docs/MODEL_PROVIDERS.md`, `docs/ROLE_FALLBACK_MATRIX.md` - the team and how it is routed
- `docs/DATA_MODEL.md`, `docs/DATABASE_MIGRATION_REPORT.md` - the schema
- `docs/SECURITY.md` - auth, transport, uploads, secrets, audit
- `docs/TESTING.md` - what the test commands actually cover
- `docs/SETUP.md`, `docs/DEPLOYMENT.md` - running and deploying it
- `docs/KNOWN_LIMITATIONS.md` - what this build does not do or does not prove
- `docs/decisions/` - architecture decision records
- `docs/README.md` - the full index, including the phase-by-phase build reports

### Honest state

- A personal experiment with a single owner: no per-person accounts, no billing, no onboarding, no SLA, no outside users yet. It is not a product.
- The live deployment is private and its URL is not published here.
- R2 is not enabled on the owner's account, so uploads use KV. The R2 code path exists and is unit-tested with a fake bucket, but has never run against a real bucket.
- Video and audio analysis are paid at the provider, so they are disabled until a free route exists.

### License

MIT - see `LICENSE`.

### Maintainer

**Abdulrhman Hindawy** ([@Hindawy-edit](https://github.com/Hindawy-edit)) - owner of the project and its main maintainer. This is a one-person project: every commit, the specification and the change orders come from him.
