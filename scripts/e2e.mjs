#!/usr/bin/env node
/**
 * Integration test against a running dev server (real Workers runtime: D1, R2, Durable Objects,
 * inline orchestrator). Start `npm run dev` first, then run `node scripts/e2e.mjs`.
 * Every assertion hits the real HTTP API. Nothing is stubbed inside this script.
 */
const BASE = process.env.BASE_URL || "http://127.0.0.1:8788";

let pass = 0;
const failures = [];
function check(name, ok, detail = "") {
  if (ok) {
    pass += 1;
    console.log("PASS " + name);
  } else {
    failures.push(name + (detail ? " :: " + detail : ""));
    console.log("FAIL " + name + (detail ? " :: " + detail : ""));
  }
}

async function api(path, init = {}) {
  const res = await fetch(BASE + path, {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers || {}) },
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text, headers: res.headers };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitRun(runId, timeoutMs = 90000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    const res = await api("/api/runs/" + runId);
    last = res.json;
    const status = res.json?.run?.status;
    if (status && !["queued", "planning", "running", "reviewing", "revision"].includes(status)) return last;
    await sleep(500);
  }
  return last;
}

function dedupeById(events) {
  const seen = new Map();
  for (const event of events) if (!seen.has(event.event_id)) seen.set(event.event_id, event);
  return [...seen.values()];
}

async function collectWs(conversationId, runId) {
  return new Promise((resolve) => {
    const events = [];
    let settled = false;
    const ws = new WebSocket(BASE.replace("http", "ws") + "/ws/conversations/" + conversationId);
    const finish = () => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      resolve(events);
    };
    const timer = setTimeout(finish, 6000);
    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "subscribe", runId, after: 0 })));
    ws.addEventListener("message", (msg) => {
      try {
        const parsed = JSON.parse(String(msg.data));
        if (parsed.kind === "event" && parsed.event) {
          events.push(parsed.event);
          if (parsed.event.type === "run.completed" || parsed.event.type === "run.failed") {
            clearTimeout(timer);
            setTimeout(finish, 300);
          }
        }
      } catch {
        /* ignore non json frames */
      }
    });
    ws.addEventListener("error", finish);
    ws.addEventListener("close", () => {
      clearTimeout(timer);
      finish();
    });
  });
}

async function main() {
  const health = await api("/api/health");
  check("health returns ok", health.status === 200 && health.json?.status === "ok", JSON.stringify(health.json));
  check("health reports mock provider mode", health.json?.provider_mode === "mock", String(health.json?.provider_mode));

  const boot = await api("/api/bootstrap");
  const project = boot.json?.projects?.[0];
  check("bootstrap returns the demo project", Boolean(project?.id), String(boot.json?.projects?.length));
  check("bootstrap returns the seeded agent team", (boot.json?.agents?.length ?? 0) >= 8, String(boot.json?.agents?.length));
  const enabledAgents = (boot.json?.agents ?? []).filter((a) => a.enabled === 1);
  check("at least seven agents are enabled", enabledAgents.length >= 7, String(enabledAgents.length));

  const models = await api("/api/models");
  const modelRows = models.json?.models ?? models.json ?? [];
  check("model registry is not empty", Array.isArray(modelRows) && modelRows.length > 0, String(modelRows?.length));
  const paid = (Array.isArray(modelRows) ? modelRows : []).filter(
    (m) => Number(m.prompt_price ?? 0) !== 0 || Number(m.completion_price ?? 0) !== 0,
  );
  check("no paid model is registered", paid.length === 0, paid.map((m) => m.model_id).join(","));

  const conv = await api("/api/conversations", {
    method: "POST",
    body: JSON.stringify({ project_id: project.id, title: "E2E run " + new Date().toISOString() }),
  });
  const conversationId = conv.json?.conversation?.id ?? conv.json?.id;
  check("conversation created", Boolean(conversationId), JSON.stringify(conv.json).slice(0, 200));

  const brief =
    "Visual direction for a Saudi fintech launch: restrained editorial type, warm neutral palette, motion for a 15 second teaser.";
  const idem = "e2e-" + Date.now();
  const send = await api("/api/messages", {
    method: "POST",
    body: JSON.stringify({ conversation_id: conversationId, text: brief, mode: "creative", idempotency_key: idem }),
  });
  const runId = send.json?.run_id;
  check("message accepted with a run id", send.status === 202 && Boolean(runId), JSON.stringify(send.json).slice(0, 200));

  const replay = await api("/api/messages", {
    method: "POST",
    body: JSON.stringify({ conversation_id: conversationId, text: brief, mode: "creative", idempotency_key: idem }),
  });
  check(
    "duplicate send is an idempotent replay",
    replay.json?.idempotent_replay === true && replay.json?.run_id === runId,
    JSON.stringify(replay.json).slice(0, 200),
  );

  const wsFrames = await collectWs(conversationId, runId);
  const wsEvents = dedupeById(wsFrames);
  check("websocket delivered events", wsEvents.length > 0, "received " + wsEvents.length + " frames");
  const seqs = wsEvents.map((e) => e.sequence_id).sort((a, b) => a - b);
  const contiguous = seqs.every((v, i) => v === i + 1);
  check(
    "replayed event sequence is unique and gap free",
    contiguous,
    JSON.stringify(seqs.slice(0, 14)),
  );

  const runDetail = await waitRun(runId);
  const run = runDetail?.run;
  check("run finished", run?.status === "completed", String(run?.status) + " " + String(run?.error ?? ""));
  const tasks = runDetail?.tasks ?? [];
  check("plan produced at least two tasks", tasks.length >= 2, String(tasks.length));
  check(
    "every task completed",
    tasks.length > 0 && tasks.every((t) => t.status === "completed"),
    JSON.stringify(tasks.map((t) => t.status)),
  );
  check("agent runs recorded", (runDetail?.agent_runs ?? []).length >= 3, String((runDetail?.agent_runs ?? []).length));
  check("run stores the plan object", Boolean(run?.plan?.tasks?.length), JSON.stringify(run?.plan ?? null).slice(0, 120));
  check("run stayed inside the per-run model call cap", Number(run?.model_calls ?? 0) <= 24, String(run?.model_calls));

  const ev = await api("/api/runs/" + runId + "/events");
  const storedEvents = ev.json?.events ?? [];
  check(
    "stored events match the events delivered over the socket",
    storedEvents.length === wsEvents.length,
    storedEvents.length + " vs " + wsEvents.length,
  );
  const types = new Set(storedEvents.map((e) => e.type));
  for (const type of ["run.created", "run.planning", "task.created", "agent.completed", "run.completed"]) {
    check("event stream includes " + type, types.has(type), [...types].join(","));
  }

  const thread = await api("/api/conversations/" + conversationId);
  const messages = thread.json?.messages ?? [];
  const assistant = messages.filter((m) => m.role === "assistant");
  check("assistant answer persisted", assistant.length > 0, messages.length + " messages");
  check(
    "assistant answer is labelled mock",
    assistant.length > 0 && assistant.every((m) => m.provider_mode === "mock"),
    assistant.map((m) => m.provider_mode).join(","),
  );
  check("assistant answer is not empty", (assistant[0]?.content ?? "").length > 80, String((assistant[0]?.content ?? "").length));

  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  const presign = await api("/api/uploads/presign", {
    method: "POST",
    body: JSON.stringify({ project_id: project.id, filename: "probe.png", mime_type: "image/png", byte_size: png.length }),
  });
  const attachmentId = presign.json?.attachment_id;
  check("presign returns an upload target", presign.status === 200 && Boolean(attachmentId), JSON.stringify(presign.json).slice(0, 200));
  const put = await fetch(BASE + (presign.json?.upload_url ?? ""), {
    method: "PUT",
    headers: { "content-type": "image/png" },
    body: png,
  });
  check("upload body stored", put.status === 200, String(put.status));
  const complete = await api("/api/uploads/complete", { method: "POST", body: JSON.stringify({ attachment_id: attachmentId }) });
  check("upload completed", complete.json?.attachment?.status === "ready", JSON.stringify(complete.json).slice(0, 200));
  const download = await fetch(BASE + "/api/files/" + attachmentId);
  check(
    "stored file can be read back",
    download.status === 200 && download.headers.get("content-type") === "image/png",
    String(download.status),
  );

  const bad = await api("/api/uploads/presign", {
    method: "POST",
    body: JSON.stringify({ project_id: project.id, filename: "x.png", mime_type: "image/png", byte_size: 10 }),
  });
  const badPut = await fetch(BASE + (bad.json?.upload_url ?? ""), {
    method: "PUT",
    headers: { "content-type": "image/png" },
    body: Buffer.from("not a png at all"),
  });
  check("upload rejects bytes that do not match the declared type", badPut.status === 415, String(badPut.status));

  const search = await api("/api/research/search", {
    method: "POST",
    body: JSON.stringify({ project_id: project.id, query: "editorial type motion design reference" }),
  });
  const saved = search.json?.saved ?? [];
  check("research search returns saved sources", saved.length > 0, String(saved.length));
  check(
    "saved sources carry a normalized url",
    saved.every((s) => typeof s.normalized_url === "string" && s.normalized_url.length > 8),
    JSON.stringify(saved.map((s) => s.normalized_url)),
  );
  const second = await api("/api/research/search", {
    method: "POST",
    body: JSON.stringify({ project_id: project.id, query: "editorial type motion design reference" }),
  });
  const listed = await api("/api/research?project_id=" + project.id);
  const allSources = listed.json?.sources ?? [];
  const normalized = allSources.map((s) => s.normalized_url);
  // De-duplication is per run on purpose: a URL saved by an earlier run must be saved again for
  // the new run, otherwise the answer cites sources the sources panel does not show. So the rule
  // checked here is that one search never stores the same URL twice, not that a project never
  // holds a URL twice.
  const perRun = new Map();
  for (const source of allSources) {
    const key = String(source.run_id ?? "none");
    const urls = perRun.get(key) ?? [];
    urls.push(source.normalized_url);
    perRun.set(key, urls);
  }
  const duplicatedRun = [...perRun.entries()].find(([, urls]) => new Set(urls).size !== urls.length);
  check(
    "one search never stores the same source twice",
    !duplicatedRun,
    duplicatedRun ? duplicatedRun[0] + " :: " + JSON.stringify(duplicatedRun[1]) : normalized.length + " rows in " + perRun.size + " runs",
  );
  check(
    "mock-mode sources are not labelled verified",
    (second.json?.saved ?? []).every((s) => s.verification_status !== "verified"),
    JSON.stringify((second.json?.saved ?? []).map((s) => s.verification_status)),
  );

  const reference = await api("/api/references", {
    method: "POST",
    body: JSON.stringify({
      project_id: project.id,
      title: "Editorial grid study",
      source_url: "https://www.awwwards.com/websites/",
      category: "editorial",
      style_tags: ["restrained", "grid"],
      summary: "Observed: tight baseline grid, generous margins.",
      observations: "Two-column asymmetric grid.",
      interpretation: "Useful for the fintech teaser framing.",
    }),
  });
  const referenceId = reference.json?.reference?.id;
  check("reference saved", Boolean(referenceId), JSON.stringify(reference.json).slice(0, 200));
  const mood = await api("/api/moodboards", { method: "POST", body: JSON.stringify({ project_id: project.id, name: "Warm neutral" }) });
  const moodId = mood.json?.moodboard?.id;
  check("moodboard created", Boolean(moodId), JSON.stringify(mood.json).slice(0, 200));
  if (moodId && referenceId) {
    const items = await api("/api/moodboards/" + moodId + "/items", {
      method: "POST",
      body: JSON.stringify({ reference_ids: [referenceId] }),
    });
    check("moodboard item added", items.status === 200 || items.status === 201, JSON.stringify(items.json).slice(0, 200));
  } else {
    check("moodboard item added", false, "missing ids");
  }

  const agent = enabledAgents.find((a) => a.slug === "reviewer") ?? enabledAgents[0];
  const patched = await api("/api/agents/" + agent.id, {
    method: "PATCH",
    body: JSON.stringify({
      system_prompt:
        "You are the reviewer. State what is observed, what is inferred and what remains unverified. Never invent a source. " +
        Date.now(),
    }),
  });
  check(
    "agent prompt updated and versioned",
    patched.status === 200 && Number(patched.json?.agent?.version) > Number(agent.version ?? 0),
    JSON.stringify(patched.json).slice(0, 160),
  );
  const versions = await api("/api/agents/" + agent.id + "/prompts");
  check("prompt version history recorded", (versions.json?.versions ?? []).length > 0, String((versions.json?.versions ?? []).length));

  const test = await api("/api/models/test", {
    method: "POST",
    body: JSON.stringify({ model_id: "mock/planner-v1", capabilities: ["text", "json"] }),
  });
  const results = test.json?.results ?? [];
  check("capability test ran", results.length === 2, JSON.stringify(test.json).slice(0, 200));
  check(
    "capability test recorded a status per capability",
    results.length > 0 && results.every((r) => typeof r.status === "string" && r.status.length > 0),
    JSON.stringify(results.map((r) => r.status)),
  );

  const usage = await api("/api/usage");
  const providers = usage.json?.providers ?? [];
  check("usage reports the mock provider", providers.some((p) => p.provider === "mock"), JSON.stringify(providers.map((p) => p.provider)));
  check("usage ledger recorded provider calls", (usage.json?.recent ?? []).length > 0, String((usage.json?.recent ?? []).length));

  const ph = await api("/api/providers/health");
  // These flags mirror the secrets actually present in the running environment. The suite must not
  // assume they are absent: with keys configured the app reports them as configured.
  check(
    "provider health reports the configured flags as booleans",
    typeof ph.json?.configured?.openrouter === "boolean" && typeof ph.json?.configured?.gemini === "boolean",
    JSON.stringify(ph.json?.configured),
  );
  check(
    "provider health reports a provider as configured when its key is present",
    ph.json?.configured?.openrouter === true || ph.json?.configured?.gemini === true,
    JSON.stringify(ph.json?.configured),
  );

  const audit = await api("/api/audit");
  const actions = (audit.json?.events ?? []).map((e) => e.action);
  check("audit trail recorded the run", actions.includes("message.sent"), actions.slice(0, 8).join(","));
  check("audit trail recorded the agent edit", actions.includes("agent.updated"), actions.slice(0, 8).join(","));

  const unknown = await api("/api/definitely-not-a-route");
  check(
    "unknown api route returns a json error",
    unknown.status === 404 && unknown.json?.error?.code === "not_found",
    JSON.stringify(unknown.json).slice(0, 160),
  );
  const missingRun = await api("/api/runs/run_missing");
  check("missing run returns 404", missingRun.status === 404 && missingRun.json?.error?.code === "not_found", String(missingRun.status));
  const invalid = await api("/api/messages", { method: "POST", body: JSON.stringify({ conversation_id: conversationId, text: "" }) });
  check("invalid message rejected", invalid.status === 400 || invalid.status === 422, String(invalid.status));

  const apiHeaders = (await api("/api/health")).headers;
  check(
    "api responses carry a content security policy",
    (apiHeaders.get("content-security-policy") ?? "").includes("default-src"),
    String(apiHeaders.get("content-security-policy")),
  );
  check("api responses deny framing", (apiHeaders.get("x-frame-options") ?? "").toUpperCase() === "DENY", String(apiHeaders.get("x-frame-options")));
  check("api responses set nosniff", (apiHeaders.get("x-content-type-options") ?? "") === "nosniff", String(apiHeaders.get("x-content-type-options")));

  const page = await fetch(BASE + "/");
  check("app shell served", page.status === 200 && (page.headers.get("content-type") ?? "").includes("text/html"), String(page.status));

  console.log("\n" + pass + " passed, " + failures.length + " failed, " + (pass + failures.length) + " total");
  if (failures.length) {
    console.log("\nFailures:");
    for (const f of failures) console.log(" - " + f);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("E2E script crashed:", err);
  process.exitCode = 1;
});
