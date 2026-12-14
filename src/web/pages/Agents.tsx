import { useEffect, useState } from "react";
import { apiClient } from "../lib/api";
import { useApp } from "../lib/app";
import { Panel, Pill, Spinner, StatusPill } from "../components/ui";
import type { AgentRecord } from "../../shared/types";

export function AgentsPage() {
  const { toast } = useApp();
  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [health, setHealth] = useState<string | null>(null);

  useEffect(() => {
    void apiClient.agents().then((data) => {
      setAgents(data.agents);
      if (data.agents.length) {
        setSelected(data.agents[0].id);
        setPrompt(data.agents[0].system_prompt);
      }
    });
  }, []);

  const agent = agents.find((a) => a.id === selected) ?? null;

  function select(next: AgentRecord) {
    setSelected(next.id);
    setPrompt(next.system_prompt);
    setHealth(null);
  }

  async function save() {
    if (!agent) return;
    setBusy(true);
    try {
      const updated = await apiClient.patchAgent(agent.id, { system_prompt: prompt });
      setAgents((current) => current.map((a) => (a.id === agent.id ? updated.agent : a)));
      toast("Prompt saved as version " + updated.agent.version, "ok");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Save failed", "err");
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    if (!agent) return;
    setBusy(true);
    setHealth(null);
    try {
      const result = await apiClient.testAgent(agent.id);
      setHealth(result.status === "healthy" ? "healthy: " + (result.output ?? "") : "failed: " + (result.error ?? ""));
      toast("Health check " + result.status, result.status === "healthy" ? "ok" : "err");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Test failed", "err");
    } finally {
      setBusy(false);
    }
  }

  if (!agents.length) return <div className="page"><Spinner label="Loading agents" /></div>;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Agent Studio</h1>
          <div className="page-sub">Agents are records, not code. Prompt edits create a new prompt version.</div>
        </div>
      </div>
      <div className="grid-2">
        <Panel className="panel-pad">
          <div className="card-title" style={{ marginBottom: 10 }}>Team</div>
          <div className="stack">
            {agents.map((item) => (
              <button key={item.id} className={"nav-item" + (item.id === selected ? " active" : "")} onClick={() => select(item)}>
                <span style={{ flex: 1, textAlign: "start" }}>
                  <span className="small">{item.name}</span>
                  <span className="tiny muted" style={{ display: "block" }}>{item.role} · assigned {item.model_id}</span>
                </span>
                <Pill tone={item.enabled ? "ok" : "info"}>{item.enabled ? "on" : "off"}</Pill>
              </button>
            ))}
          </div>
        </Panel>
        <Panel className="panel-pad">
          {agent ? (
            <>
              <div className="between">
                <div>
                  <div className="card-title">{agent.name}</div>
                  <div className="tiny muted">{agent.description}</div>
                </div>
                <StatusPill status={agent.last_health_status ?? "unverified"} />
              </div>
              <div className="row wrap" style={{ margin: "10px 0" }}>
                <Pill tone="accent" dot={false}>assigned {agent.provider}/{agent.model_id}</Pill>
                <Pill>temp {agent.temperature}</Pill>
                <Pill>v{agent.version}</Pill>
              </div>
              <div className="tiny muted" style={{ marginBottom: 8 }}>
                {agent.last_answer
                  ? "Last successful call answered by " +
                    agent.last_answer.provider +
                    "/" +
                    agent.last_answer.model_id +
                    (agent.last_answer.endpoint_id ? " on " + agent.last_answer.endpoint_id : "") +
                    "."
                  : "No successful call recorded yet."}{" "}
                The assigned route is the configured default; a live call tries the agent's role chain first, so
                the model that answers can be a different one.
              </div>
              <label className="label">System prompt</label>
              <textarea className="textarea" rows={10} value={prompt} onChange={(event) => setPrompt(event.target.value)} />
              <div className="row" style={{ marginTop: 10 }}>
                <button className="btn btn-primary" onClick={() => void save()} disabled={busy || prompt === agent.system_prompt}>
                  Save prompt
                </button>
                <button className="btn" onClick={() => void test()} disabled={busy}>
                  Test connection
                </button>
              </div>
              {health ? <div className="small muted" style={{ marginTop: 10 }}>{health}</div> : null}
            </>
          ) : null}
        </Panel>
      </div>
    </div>
  );
}
