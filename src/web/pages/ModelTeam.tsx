import { useEffect, useState } from "react";
import { apiClient } from "../lib/api";
import { useApp } from "../lib/app";
import { Panel, Pill, Spinner } from "../components/ui";
import type { ModelEndpoint } from "../../shared/types";
import { BenchmarksPanel } from "./Benchmarks";

type TeamData = Awaited<ReturnType<typeof apiClient.modelTeam>>;

const STATE_ORDER = ["ACTIVE_VERIFIED", "CANDIDATE", "PAUSED", "LOCKED_PAID", "BACKGROUND_SERVICE", "RETIRED"];

const STATE_LABEL: Record<string, string> = {
  ACTIVE_VERIFIED: "Active, verified",
  CANDIDATE: "Candidates",
  PAUSED: "Paused",
  LOCKED_PAID: "Paid, locked",
  BACKGROUND_SERVICE: "Background service",
  RETIRED: "Retired",
};

const STATE_NOTE: Record<string, string> = {
  ACTIVE_VERIFIED: "routed for its role",
  CANDIDATE: "awaiting benchmark and approval",
  PAUSED: "kept, not routed",
  LOCKED_PAID: "never routed in free-only mode",
  BACKGROUND_SERVICE: "embeddings and reranking, not chat",
  RETIRED: "history only, out of new work",
};

function tone(status: string): "ok" | "warn" | "err" | "info" {
  if (status === "free_active") return "ok";
  if (status === "free_trial") return "warn";
  if (status === "paid_locked" || status === "deprecated") return "err";
  return "info";
}

export function ModelTeamPage() {
  const { toast } = useApp();
  const [data, setData] = useState<TeamData | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [stateFilter, setStateFilter] = useState<string | null>(null);

  async function load() {
    setData(await apiClient.modelTeam());
  }

  useEffect(() => {
    void load();
  }, []);

  async function toggle(endpoint: ModelEndpoint) {
    setBusy(endpoint.endpoint_id);
    try {
      await apiClient.patchEndpoint(endpoint.endpoint_id, { enabled: endpoint.enabled !== 1 });
      await load();
      toast(endpoint.enabled === 1 ? "Endpoint disabled" : "Endpoint enabled", "ok");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not change the endpoint", "err");
    } finally {
      setBusy(null);
    }
  }

  async function lifecycle(modelId: string, status: string, reason: string) {
    const label = STATE_LABEL[status] ?? status;
    if (!window.confirm("Move this model to " + label + "? Its history stays readable either way.")) return;
    setBusy(modelId);
    try {
      await apiClient.setModelLifecycle(modelId, status, reason);
      await load();
      toast("Model moved to " + label, "ok");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not change the lifecycle state", "err");
    } finally {
      setBusy(null);
    }
  }

  async function resume(endpointId: string) {
    setBusy(endpointId);
    try {
      const result = await apiClient.resumeEndpoint(endpointId);
      toast(result.resumed ? "Endpoint resumed" : result.reason, result.resumed ? "ok" : "info");
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not resume the endpoint", "err");
    } finally {
      setBusy(null);
    }
  }

  async function test(endpoint: ModelEndpoint) {
    setBusy(endpoint.endpoint_id);
    try {
      const result = await apiClient.testEndpoint(endpoint.endpoint_id);
      toast(
        endpoint.provider_model_id + ": " + result.status + (result.detail ? " - " + result.detail.slice(0, 80) : ""),
        result.status === "passed" ? "ok" : "info",
      );
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Test failed", "err");
    } finally {
      setBusy(null);
    }
  }

  if (!data) return <div className="page"><Spinner label="Loading model team" /></div>;

  const countByState: Record<string, number> = {};
  for (const item of data.models) {
    const state = item.model.lifecycle_status ?? "CANDIDATE";
    countByState[state] = (countByState[state] ?? 0) + 1;
  }
  const counts = { active: 0, trial: 0, locked: 0, unverified: 0 };
  for (const model of data.models) {
    for (const endpoint of model.endpoints) {
      if (endpoint.billing_status === "free_active") counts.active++;
      else if (endpoint.billing_status === "free_trial") counts.trial++;
      else if (endpoint.billing_status === "paid_locked" || endpoint.billing_status === "deprecated") counts.locked++;
      else counts.unverified++;
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Model Team</h1>
          <div className="page-sub">
            One card per model identity, every provider endpoint inside it. Routing is decided server-side.
          </div>
        </div>
        <Pill tone="err">Automatic paid calls: OFF</Pill>
      </div>

      <div className="grid-3">
        <Panel className="panel-pad">
          <div className="between"><span className="card-title">Free active</span><Pill tone="ok">{counts.active}</Pill></div>
          <div className="tiny muted" style={{ marginTop: 6 }}>Verified by a live call on this account.</div>
        </Panel>
        <Panel className="panel-pad">
          <div className="between"><span className="card-title">Trial</span><Pill tone="warn">{counts.trial}</Pill></div>
          <div className="tiny muted" style={{ marginTop: 6 }}>Development and evaluation only; never routed in production.</div>
        </Panel>
        <Panel className="panel-pad">
          <div className="between"><span className="card-title">Paid, locked</span><Pill tone="err">{counts.locked}</Pill></div>
          <div className="tiny muted" style={{ marginTop: 6 }}>Registered for reference. The router refuses these in code.</div>
        </Panel>
      </div>

      <Panel className="panel-pad" style={{ marginTop: 16 }}>
        <div className="between">
          <span className="card-title">Hydrogen budget</span>
          <Pill tone={data.hydrogen.enabled ? "ok" : "warn"}>{data.hydrogen.enabled ? "enabled" : "disabled"}</Pill>
        </div>
        <div className="stack small" style={{ marginTop: 10 }}>
          <div className="between"><span className="muted">Calls allowed per run</span><span>{data.hydrogen.max_calls_per_run} (hard max {data.hydrogen.hard_max})</span></div>
          <div className="between"><span className="muted">Calls in the last 24 hours</span><span>{data.hydrogen.used_last_24h}</span></div>
          <div className="between"><span className="muted">Free-tier quota figure</span><span>not published; project specific</span></div>
        </div>
      </Panel>

      <Panel className="panel-pad" style={{ marginTop: 16 }}>
        <div className="card-title">Provider accounts</div>
        <div className="tiny muted" style={{ marginTop: 4 }}>
          Limits are per account, not per model. One spent account blocks every endpoint on it.
        </div>
        <table className="table" style={{ marginTop: 10 }}>
          <thead>
            <tr>
              <th>Account</th>
              <th>Bucket</th>
              <th>Used today</th>
              <th>Daily</th>
              <th>Soft cap</th>
              <th>Tokens / units</th>
            </tr>
          </thead>
          <tbody>
            {data.accounts.map((account) => {
              const used = data.usage.find((u) => u.provider === account.provider);
              return (
                <tr key={account.provider}>
                  <td className="small">{account.provider}</td>
                  <td className="tiny muted">{account.bucket}</td>
                  <td className="small">{used?.usedToday ?? 0}</td>
                  <td className="small">{account.perDay === null ? "not published" : account.perDay}</td>
                  <td className="small">{account.softPerDay ?? "-"}</td>
                  <td className="tiny muted">
                    {account.tokensPerDay ? account.tokensPerDay + " tokens/day" : null}
                    {account.unitsPerDay ? account.unitsPerDay + " " + account.unitName + "/day" : null}
                    {!account.tokensPerDay && !account.unitsPerDay ? "-" : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Panel>

      <Panel className="panel-pad" style={{ marginTop: 16 }}>
        <div className="between">
          <span className="card-title">Provider data use</span>
          <Pill tone={data.consent.value === "granted" ? "ok" : "warn"}>
            consent: {data.consent.value.replace(/_/g, " ")}
          </Pill>
        </div>
        <div className="small muted" style={{ marginTop: 8 }}>
          {data.consent.note || "No consent note recorded."}
        </div>
      </Panel>

      <BenchmarksPanel />

      <div className="row wrap" style={{ gap: 6, marginTop: 16 }}>
        <button className={"btn btn-sm" + (stateFilter === null ? " btn-primary" : "")} onClick={() => setStateFilter(null)}>
          All states ({data.models.length})
        </button>
        {STATE_ORDER.map((state) => (
          <button
            key={state}
            className={"btn btn-sm" + (stateFilter === state ? " btn-primary" : "")}
            onClick={() => setStateFilter(state)}
          >
            {STATE_LABEL[state]} ({countByState[state] ?? 0})
          </button>
        ))}
      </div>

      <div className="stack" style={{ marginTop: 12 }}>
        {STATE_ORDER.filter((state) => stateFilter === null || stateFilter === state).map((state) => {
          const models = data.models.filter((item) => (item.model.lifecycle_status ?? "CANDIDATE") === state);
          return (
            <div key={state} className="stack">
              <div className="between" style={{ marginTop: 8 }}>
                <span className="card-title">
                  {STATE_LABEL[state]} <span className="tiny muted">· {STATE_NOTE[state]}</span>
                </span>
                <Pill tone={state === "ACTIVE_VERIFIED" ? "ok" : state === "RETIRED" ? "err" : "info"}>{models.length}</Pill>
              </div>
              {models.length === 0 ? (
                <div className="tiny muted">No model in this state.</div>
              ) : (
                models.map((model) => {
                  const expanded = open === model.model.canonical_model_id;
                  const retired = state === "RETIRED";
                  return (
                    <Panel key={model.model.canonical_model_id} className="panel-pad">
                      <div className="between">
                        <div>
                          <div className="card-title">{model.model.display_name}</div>
                          <div className="tiny muted">
                            {model.model.publisher} · {model.model.model_family} · role {model.model.preferred_agent_role || "unassigned"}
                          </div>
                        </div>
                        <div className="row wrap" style={{ gap: 6 }}>
                          <Pill tone="info">
                            {model.endpoints.length} endpoint{model.endpoints.length === 1 ? "" : "s"}
                          </Pill>
                          <button className="btn btn-sm" onClick={() => setOpen(expanded ? null : model.model.canonical_model_id)}>
                            {expanded ? "Hide" : "Details"}
                          </button>
                          {state !== "ACTIVE_VERIFIED" && !retired ? (
                            <button
                              className="btn btn-sm"
                              disabled={busy === model.model.canonical_model_id}
                              onClick={() => void lifecycle(model.model.canonical_model_id, "ACTIVE_VERIFIED", "promoted by owner")}
                            >
                              Promote
                            </button>
                          ) : null}
                          {state === "ACTIVE_VERIFIED" ? (
                            <button
                              className="btn btn-sm"
                              disabled={busy === model.model.canonical_model_id}
                              onClick={() => void lifecycle(model.model.canonical_model_id, "PAUSED", "paused by owner")}
                            >
                              Pause
                            </button>
                          ) : null}
                          {!retired ? (
                            <button
                              className="btn btn-sm"
                              disabled={busy === model.model.canonical_model_id}
                              onClick={() => void lifecycle(model.model.canonical_model_id, "RETIRED", "retired by owner")}
                            >
                              Retire
                            </button>
                          ) : (
                            <button
                              className="btn btn-sm"
                              disabled={busy === model.model.canonical_model_id}
                              onClick={() => void lifecycle(model.model.canonical_model_id, "CANDIDATE", "re-enabled by owner")}
                            >
                              Re-enable
                            </button>
                          )}
                        </div>
                      </div>

                      <table className="table" style={{ marginTop: 10 }}>
                        <thead>
                          <tr>
                            <th>Provider</th>
                            <th>Exact model ID</th>
                            <th>Status</th>
                            <th>Inputs</th>
                            <th>Priority</th>
                            <th>Verified</th>
                            <th />
                          </tr>
                        </thead>
                        <tbody>
                          {model.endpoints.map((endpoint) => (
                            <tr key={endpoint.endpoint_id}>
                              <td className="small">{endpoint.provider_id}</td>
                              <td className="tiny muted">{endpoint.provider_model_id}</td>
                              <td>
                                <Pill tone={tone(endpoint.billing_status)}>{endpoint.billing_status.replace(/_/g, " ")}</Pill>
                                {endpoint.enabled !== 1 ? <span className="tiny muted"> not enabled</span> : null}
                                {endpoint.status === "degraded_paused" ? (
                                  <div className="tiny" style={{ color: "var(--warn, #d99a2b)" }}>
                                    paused by the circuit breaker
                                    {endpoint.paused_reason ? ": " + endpoint.paused_reason : ""}
                                  </div>
                                ) : null}
                              </td>
                              <td className="tiny muted">{endpoint.input_modalities.join(", ")}</td>
                              <td className="small">{endpoint.priority}</td>
                              <td className="tiny muted">{endpoint.verified_at ? endpoint.verified_at.slice(0, 10) : "never"}</td>
                              <td>
                                <div className="row" style={{ gap: 6 }}>
                                  <button className="btn btn-sm" onClick={() => void test(endpoint)} disabled={busy === endpoint.endpoint_id}>
                                    {busy === endpoint.endpoint_id ? "..." : "Health check"}
                                  </button>
                                  {endpoint.status === "degraded_paused" ? (
                                    <button
                                      className="btn btn-sm"
                                      onClick={() => void resume(endpoint.endpoint_id)}
                                      disabled={busy === endpoint.endpoint_id}
                                    >
                                      Resume
                                    </button>
                                  ) : (
                                    <button className="btn btn-sm" onClick={() => void toggle(endpoint)} disabled={busy === endpoint.endpoint_id}>
                                      {endpoint.enabled === 1 ? "Disable" : "Enable"}
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>

                      {expanded ? (
                        <div className="stack small" style={{ marginTop: 10 }}>
                          <div className="tiny muted">{model.model.capability_notes}</div>
                          <div className="between"><span className="muted">Context window</span><span>{model.model.context_window.toLocaleString()} tokens</span></div>
                          <div className="between"><span className="muted">Model modalities</span><span>{model.model.input_modalities.join(", ")}</span></div>
                          <div className="between"><span className="muted">Terms</span><span className="tiny">{model.model.license_or_terms_url}</span></div>
                          <div className="between"><span className="muted">Lifecycle</span><span className="tiny">{state}</span></div>
                          {model.endpoints.map((endpoint) => (
                            <div key={"detail-" + endpoint.endpoint_id} className="panel panel-pad" style={{ marginTop: 6 }}>
                              <div className="between">
                                <span className="small">{endpoint.provider_id} · {endpoint.protocol}</span>
                                <span className="tiny muted">health {endpoint.health_status ?? "unknown"}</span>
                              </div>
                              <div className="tiny muted" style={{ marginTop: 4 }}>
                                data use: {endpoint.data_use_policy ?? "unknown"} · retention: {endpoint.retention_policy ?? "unknown"}
                                {endpoint.policy_source_url ? " · " + endpoint.policy_source_url : ""}
                              </div>
                              <div className="tiny muted" style={{ marginTop: 4 }}>
                                context {endpoint.context_limit ?? 0} · images {endpoint.supports_images ? "yes" : "no"} · video {endpoint.supports_video ? "yes" : "no"} · audio {endpoint.supports_audio ? "yes" : "no"} · tools {endpoint.supports_tools ? "yes" : "no"}
                              </div>
                              {endpoint.last_error ? <div className="tiny" style={{ marginTop: 4 }}>last error: {endpoint.last_error}</div> : null}
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </Panel>
                  );
                })
              )}
            </div>
          );
        })}
      </div>

      <div className="tiny muted" style={{ marginTop: 12 }}>
        Retired models stay readable in the runs and conversations that already used them, and are never offered for new work
        until they are re-enabled here.
      </div>
    </div>
  );
}
