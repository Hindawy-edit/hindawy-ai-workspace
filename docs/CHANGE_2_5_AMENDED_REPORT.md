# Change 2.5 (amended) - Strict role eligibility with bounded endpoint recovery

Deployed `a30e2dd0-680e-4019-b6ce-577bb643ef58`. Commits `8fa25c6`, plus the legacy-row fix.
Tests: 427 passed, 4 skipped. `tsc -p tsconfig.worker.json` clean. Migration `0034_endpoint_recovery.sql`
applied local and remote.

## Gate

**PASS** for the incident replay, with two acceptance tests provable only by unit test (named below).

## The incident replay, live

`ep_gemini_flash_lite` served research, coding and visual and was sitting in the old permanent-failure
state after its 503s (`consecutive_failures = 2`, `health_status = failed`, still enabled). The only
vision backup, `ep_or_supervl` on OpenRouter, was at its daily cap.

- `POST /api/models/ep_gemini_flash_lite/probe` -> `{"probed": true, "outcome": "success", "reason":
  "probe answered"}`, 2,715 ms, no user prompt and no attachment.
- Immediately afterwards: `consecutive_failures = 0`, `health_status = healthy`, `probe_state = idle`,
  and `endpoint_probe_log` holds the outcome with its reason and timestamp.
- A second probe in the same minute was refused: `{"probed": false, "outcome": "skipped", "reason":
  "endpoint is already healthy"}`.
- The endpoint is therefore eligible again for research, coding and visual. It was never permanently
  removed, and no text model was ever substituted for the image task.

## What the policy now is

`src/worker/routing/eligibility.ts` is the single decision point, pure and fully tested. States:
`healthy`, `cooldown`, `recovery_probe_pending`, `recovery_probe_running`, `disabled`,
`configuration_blocked`, `provider_quota_blocked`.

- Cooldown: `min(30s * 2^(n-1), 300s)` on consecutive temporary failures counted per endpoint, never
  per provider. 30s, 60s, 120s, 240s, then 300s.
- Temporary means 502, 503, 504, or a classified endpoint timeout. A bare 429 is deliberately not
  temporary: it has to be classified from body and headers, so it never becomes a cooldown on its own.
- Cooldown expiry does not restore eligibility. It permits exactly one recovery probe: 10 second
  timeout, one attempt, one at a time per endpoint (the claim is an atomic conditional update),
  three scheduled probes per hour per endpoint, fixed harmless prompt, no user text, no attachments,
  counted against provider quota and passed through the zero-spend guard.
- Success resets the counter and restores the endpoint. Failure increments it and restarts the
  bounded cooldown.
- `provider_quota_blocked` outranks everything: a cooldown expiry and a successful model probe cannot
  lift it. Only a recorded reset does.
- Configuration failures stay permanent: credentials, permissions, disabled, unverified, paid or
  unknown billing.
- `recordEndpointFailure` no longer disables an endpoint at any failure count.

## Acceptance tests: proven live vs unit only

Proven live: single 503 puts the endpoint in cooldown rather than permanent failure (replay above);
the endpoint becomes probe-eligible; a successful probe restores eligibility; a second probe is
refused; probe outcome recorded with timestamp and reason; no user prompt or attachment in the probe;
the healthy endpoint on another provider stayed eligible throughout.

Proven by unit test only, and why:
- Provider-wide exhaustion outranking cooldown expiry and a successful probe. Proving this live would
  require driving a real provider account to exhaustion, which the zero-spend policy forbids.
- Cooldown extending to exactly 300s and never beyond under repeated failures: needs five timed
  failures over minutes; the schedule is proven by the pure function instead.
- Concurrent requests cannot run two probes: proven with the atomic claim plus a unit test, not with
  two racing live Workers.
- Recovery cannot enable a disabled, unverified, paid or modality-incompatible endpoint: the probe
  path is refused before any request, proven by unit test; deliberately not exercised live.
