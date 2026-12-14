import { useEffect, useMemo, useState } from "react";
import { apiClient } from "../lib/api";
import { useApp } from "../lib/app";
import { Panel, Pill, Spinner } from "../components/ui";
import type { RegistryEndpoint } from "../../shared/types";

type Registry = {
  endpoints: RegistryEndpoint[];
  providers: { provider: string; endpoints: RegistryEndpoint[] }[];
  counts: {
    total: number;
    primary: number;
    backup: number;
    conditional: number;
    disabled: number;
    retired: number;
    paused: number;
  };
};

const CLASS_LABEL: Record<RegistryEndpoint["classification"], string> = {
  primary: "primary",
  backup: "backup",
  conditional: "conditional",
  disabled: "disabled",
  retired: "retired",
  paused: "paused (returns after cooldown)",
};

const CLASS_TONE: Record<RegistryEndpoint["classification"], "ok" | "warn" | "info" | "err"> = {
  primary: "ok",
  backup: "warn",
  conditional: "info",
  disabled: "info",
  retired: "err",
  paused: "warn",
};

const FREE_STATUSES = new Set(["free", "free_active", "free_shared_quota", "free_trial"]);

export function ModelsPage() {
  const { toast } = useApp();
  const [registry, setRegistry] = useState<Registry | null>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<"all" | "routed" | "primary">("routed");

  async function load() {
    const data = await apiClient.modelsRegistry();
    setRegistry(data);
  }

  useEffect(() => {
    void load().catch((err) => toast(err instanceof Error ? err.message : "Could not load the registry", "err"));
  }, []);

  async function sync() {
    setBusy(true);
    try {
      const result = await apiClient.syncModels("openrouter");
      toast("Synced " + result.discovered + " OpenRouter models, " + result.free + " free", "ok");
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Sync failed", "err");
    } finally {
      setBusy(false);
    }
  }

  const RANK: Record<RegistryEndpoint["classification"], number> = {
    primary: 0,
    backup: 1,
    conditional: 2,
    paused: 3,
    disabled: 4,
    retired: 5,
  };

  const groups = useMemo(() => {
    if (!registry) return [];
    return registry.providers
      .map((group) => ({
        ...group,
        endpoints: group.endpoints
          .filter((endpoint) => {
            if (filter === "routed") {
              // A chain member that is paused still belongs in this view: hiding it makes a primary look missing.
              return (
                endpoint.classification === "primary" ||
                endpoint.classification === "backup" ||
                (endpoint.classification === "paused" && endpoint.roles.length > 0)
              );
            }
            if (filter === "primary") return endpoint.classification === "primary";
            return true;
          })
          .sort((a, b) => RANK[a.classification] - RANK[b.classification] || a.display_name.localeCompare(b.display_name)),
      }))
      .filter((group) => group.endpoints.length)
      .sort((a, b) => {
        const best = (g: typeof a) => Math.min(...g.endpoints.map((e) => RANK[e.classification]));
        return best(a) - best(b) || b.endpoints.length - a.endpoints.length || a.provider.localeCompare(b.provider);
      });
  }, [registry, filter]);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Model Registry</h1>
          <div className="page-sub">
            Every endpoint this deployment can call, from every provider. Free-only is enforced before each call.
          </div>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <select className="input" value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
            <option value="all">All endpoints</option>
            <option value="routed">Routed (primary + backup)</option>
            <option value="primary">Primaries only</option>
          </select>
          <button className="btn" onClick={() => void sync()} disabled={busy}>
            {busy ? "Working..." : "Sync OpenRouter catalog"}
          </button>
        </div>
      </div>

      {!registry ? <Spinner label="Loading registry" /> : null}

      {registry ? (
        <div className="panel panel-pad small" style={{ marginBottom: 12, display: "flex", gap: 16, flexWrap: "wrap" }}>
          <span>{registry.counts.total} endpoints</span>
          <span>
            <Pill tone="ok">{registry.counts.primary} primary</Pill>
          </span>
          <span>
            <Pill tone="warn">{registry.counts.backup} backup</Pill>
          </span>
          <span>
            <Pill tone="info">{registry.counts.conditional} conditional</Pill>
          </span>
          <span>
            <Pill tone="warn">{registry.counts.paused} paused</Pill>
          </span>
          <span>
            <Pill tone="info">{registry.counts.disabled} disabled</Pill>
          </span>
          <span>
            <Pill tone="err">{registry.counts.retired} retired</Pill>
          </span>
        </div>
      ) : null}

      {groups.map((group) => (
        <Panel key={group.provider} className="panel-pad" style={{ marginBottom: 14 }}>
          <div className="row" style={{ marginBottom: 8, gap: 10, alignItems: "baseline" }}>
            <strong>{group.provider}</strong>
            <span className="tiny muted">
              {group.endpoints.length} endpoint{group.endpoints.length === 1 ? "" : "s"}
            </span>
          </div>
          <table className="table">
            <thead>
              <tr>
                <th>Model</th>
                <th>Classification</th>
                <th>Roles</th>
                <th>Free</th>
                <th>Input</th>
                <th>Health</th>
              </tr>
            </thead>
            <tbody>
              {group.endpoints.map((endpoint) => (
                <tr key={endpoint.endpoint_id}>
                  <td>
                    <div className="small">{endpoint.display_name}</div>
                    <div className="tiny muted">{endpoint.model_id}</div>
                  </td>
                  <td>
                    <Pill tone={CLASS_TONE[endpoint.classification]}>{CLASS_LABEL[endpoint.classification]}</Pill>
                    {!endpoint.enabled ? <div className="tiny muted">disabled</div> : null}
                  </td>
                  <td className="tiny">
                    {endpoint.roles.length ? (
                      endpoint.roles.map((r) => r.role + (r.position === 0 ? " ★" : "")).join(", ")
                    ) : (
                      <span className="muted">not routed</span>
                    )}
                  </td>
                  <td>
                    {FREE_STATUSES.has(endpoint.billing_status) ? (
                      <Pill tone="ok">$0</Pill>
                    ) : (
                      <Pill tone="err">{endpoint.billing_status || "unknown"}</Pill>
                    )}
                  </td>
                  <td className="tiny muted">{endpoint.input_modalities.join(", ")}</td>
                  <td className="tiny">
                    <span className={endpoint.health === "failed" ? "danger" : "muted"}>{endpoint.health || "unknown"}</span>
                    {endpoint.last_error ? <div className="tiny muted">{endpoint.last_error.slice(0, 80)}</div> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      ))}

      {registry && !groups.length ? <Panel className="panel-pad small">No endpoints match this filter.</Panel> : null}
    </div>
  );
}
