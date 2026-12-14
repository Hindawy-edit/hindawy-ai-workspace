import { useEffect, useState } from "react";
import { apiClient } from "../lib/api";
import { useApp } from "../lib/app";
import { Panel, Spinner, StatusPill } from "../components/ui";

interface RunRow {
  id: string;
  status: string;
  mode: string;
  provider_mode: string;
  created_at: string;
}

export function WorkflowsPage() {
  const { bootstrap } = useApp();
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    void apiClient
      .bootstrap()
      .then((data) => setRuns(data.runs as unknown as RunRow[]))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Runs</h1>
          <div className="page-sub">Every message triggers one durable run. Events stream over a Durable Object.</div>
        </div>
      </div>
      {loading ? <Spinner label="Loading runs" /> : null}
      <Panel className="panel-pad">
        <table className="table">
          <thead>
            <tr>
              <th>Run</th>
              <th>Mode</th>
              <th>Provider</th>
              <th>Status</th>
              <th>Started</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((run) => (
              <tr key={run.id}>
                <td className="tiny">{run.id}</td>
                <td className="small">{run.mode}</td>
                <td className="small">{run.provider_mode}</td>
                <td><StatusPill status={run.status} /></td>
                <td className="tiny muted">{run.created_at.slice(0, 16).replace("T", " ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!runs.length && !loading ? <div className="small muted">No runs yet. Send a message from the workspace.</div> : null}
      </Panel>
      <div className="small muted" style={{ marginTop: 12 }}>
        Provider mode: {bootstrap?.app.provider_mode ?? "mock"}
      </div>
    </div>
  );
}
