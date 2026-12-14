import { useEffect, useState } from "react";
import { apiClient } from "../lib/api";
import { useApp } from "../lib/app";
import { Panel, Pill, Spinner } from "../components/ui";

type BenchData = Awaited<ReturnType<typeof apiClient.benchmarks>>;
type RunDetail = Awaited<ReturnType<typeof apiClient.benchmarkRun>>;

function recTone(code: string | null): "ok" | "warn" | "err" | "info" {
  if (code === "PROMOTE") return "ok";
  if (code === "KEEP") return "info";
  if (code === "KEEP AS FALLBACK") return "warn";
  if (code === "REJECT") return "err";
  return "info";
}

const DIMENSION_ORDER = [
  "correctness",
  "completeness",
  "instruction_adherence",
  "groundedness",
  "modality_quality",
  "structured_output",
  "latency",
  "availability",
  "quota_efficiency",
  "tool_use",
  "cost_per_task",
];

export function BenchmarksPanel() {
  const { toast } = useApp();
  const [data, setData] = useState<BenchData | null>(null);
  const [suiteId, setSuiteId] = useState<string>("");
  const [endpointId, setEndpointId] = useState<string>("");
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [openCase, setOpenCase] = useState<string | null>(null);

  async function load() {
    const next = await apiClient.benchmarks();
    setData(next);
    if (!suiteId && next.suites.length) setSuiteId(next.suites[0].suite_id);
    return next;
  }

  useEffect(() => {
    void load();
  }, []);

  async function openRun(runId: string) {
    setBusy(runId);
    try {
      setDetail(await apiClient.benchmarkRun(runId));
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not load the run", "err");
    } finally {
      setBusy(null);
    }
  }

  async function runBenchmark() {
    if (!suiteId || !endpointId) return;
    setBusy("create");
    setProgress("Creating the run");
    try {
      const created = await apiClient.createBenchmarkRun({ suite_id: suiteId, endpoint_id: endpointId });
      let run = created.run;
      let guard = 0;
      while (run.status !== "complete" && run.status !== "failed" && run.status !== "quota_blocked" && guard < 40) {
        guard++;
        setProgress(
          "Running cases: " + (run.scored_cases + run.skipped_cases + run.error_cases) + " of " + run.total_cases + " recorded",
        );
        const step = await apiClient.stepBenchmarkRun(run.benchmark_run_id, 3);
        run = step.run;
      }
      setProgress(null);
      setDetail(await apiClient.benchmarkRun(run.benchmark_run_id));
      await load();
      if (run.status === "quota_blocked") {
        toast(run.blocked_reason ?? "Benchmark stopped: provider quota is exhausted. Step it again once quota resets.", "err");
      } else {
        toast(
          "Benchmark finished: " + (run.weighted_score === null ? "no score" : run.weighted_score + "/100") + " · " + (run.recommendation ?? "no recommendation"),
          run.recommendation === "REJECT" ? "err" : "ok",
        );
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "Benchmark failed", "err");
      setProgress(null);
    } finally {
      setBusy(null);
    }
  }

  async function feedback(resultId: string, verdict: "good" | "bad") {
    try {
      await apiClient.benchmarkFeedback(resultId, verdict, null);
      if (detail) setDetail(await apiClient.benchmarkRun(detail.run.benchmark_run_id));
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save feedback", "err");
    }
  }

  if (!data) return <Panel className="panel-pad" style={{ marginTop: 16 }}><Spinner label="Loading benchmarks" /></Panel>;

  const selectedSuite = data.suites.find((suite) => suite.suite_id === suiteId) ?? null;
  const suiteRuns = data.runs.filter((run) => run.suite_id === suiteId);

  return (
    <Panel className="panel-pad" style={{ marginTop: 16 }}>
      <div className="between">
        <div>
          <span className="card-title">Benchmark scorecards</span>
          <div className="tiny muted" style={{ marginTop: 4 }}>
            Same cases, same rubric, every candidate. Scores are computed from machine checks; a suite that never ran shows no score.
          </div>
        </div>
        <Pill tone="info">no paid calls</Pill>
      </div>

      <div className="row wrap" style={{ gap: 8, marginTop: 12 }}>
        <select className="input" value={suiteId} onChange={(event) => setSuiteId(event.target.value)} aria-label="Benchmark suite">
          {data.suites.map((suite) => (
            <option key={suite.suite_id} value={suite.suite_id}>
              {suite.suite_key} · {suite.name} ({suite.case_count} cases)
            </option>
          ))}
        </select>
        <select className="input" value={endpointId} onChange={(event) => setEndpointId(event.target.value)} aria-label="Model endpoint">
          <option value="">Choose an endpoint</option>
          {data.endpoints
            .filter((endpoint) => endpoint.lifecycle_status !== "RETIRED")
            .map((endpoint) => (
              <option key={endpoint.endpoint_id} value={endpoint.endpoint_id}>
                {endpoint.display_name} · {endpoint.provider_id} · {endpoint.billing_status.replace(/_/g, " ")}
              </option>
            ))}
        </select>
        <button
          className="btn btn-sm"
          onClick={() => void runBenchmark()}
          disabled={busy !== null || !suiteId || !endpointId || (selectedSuite?.case_count ?? 0) === 0}
        >
          {busy === "create" ? "Running..." : "Run benchmark"}
        </button>
        {progress ? <span className="tiny muted">{progress}</span> : null}
      </div>

      {selectedSuite ? (
        <div className="tiny muted" style={{ marginTop: 8 }}>
          {selectedSuite.description} · version {selectedSuite.version} · role weights: {selectedSuite.default_role} · minimum{" "}
          {selectedSuite.min_cases} scored cases, {selectedSuite.recommended_cases} recommended
          {selectedSuite.cases_note ? " · " + selectedSuite.cases_note : ""}
        </div>
      ) : null}

      <table className="table" style={{ marginTop: 12 }}>
        <thead>
          <tr>
            <th>Suite</th>
            <th>Model</th>
            <th>Cases</th>
            <th>Score</th>
            <th>Availability</th>
            <th>Median latency</th>
            <th>Recommendation</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {suiteRuns.length === 0 ? (
            <tr>
              <td colSpan={8} className="small muted">
                Not run. This suite has no run on any endpoint yet, so there is no score to show.
              </td>
            </tr>
          ) : (
            suiteRuns.map((run) => {
              const endpoint = data.endpoints.find((item) => item.endpoint_id === run.endpoint_id);
              return (
                <tr key={run.benchmark_run_id}>
                  <td className="small">{selectedSuite?.suite_key ?? run.suite_id}</td>
                  <td className="small">
                    {endpoint?.display_name ?? run.provider_model_id}
                    <div className="tiny muted">{run.provider}/{run.provider_model_id}</div>
                  </td>
                  <td className="small">
                    {run.scored_cases}/{run.total_cases}
                    {run.error_cases ? <span className="tiny muted"> · {run.error_cases} errors</span> : null}
                    {run.skipped_cases ? <span className="tiny muted"> · {run.skipped_cases} unsupported</span> : null}
                  </td>
                  <td className="small">{run.weighted_score === null ? "not scored" : run.weighted_score + "/100"}</td>
                  <td className="small">{run.availability === null ? "-" : run.availability + "%"}</td>
                  <td className="small">{run.median_latency_ms === null ? "-" : run.median_latency_ms + " ms"}</td>
                  <td>
                    <Pill tone={recTone(run.recommendation)}>{run.recommendation ?? run.status}</Pill>
                  </td>
                  <td>
                    <button className="btn btn-sm" onClick={() => void openRun(run.benchmark_run_id)} disabled={busy !== null}>
                      {busy === run.benchmark_run_id ? "..." : "Open"}
                    </button>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>

      {detail ? (
        <div className="panel panel-pad" style={{ marginTop: 12 }}>
          <div className="between">
            <div>
              <div className="card-title">Run {detail.run.benchmark_run_id}</div>
              <div className="tiny muted">
                {detail.suite.name} v{detail.suite.version} · {detail.run.provider}/{detail.run.provider_model_id} ·{" "}
                {detail.run.status} · {detail.run.scored_cases}/{detail.run.total_cases} scored
              </div>
            </div>
            <div className="row wrap" style={{ gap: 6 }}>
              <Pill tone={recTone(detail.run.recommendation)}>{detail.run.recommendation ?? "no recommendation"}</Pill>
              <button className="btn btn-sm" onClick={() => setDetail(null)}>
                Close
              </button>
            </div>
          </div>
          <div className="small" style={{ marginTop: 8 }}>{detail.run.recommendation_reason}</div>

          <table className="table" style={{ marginTop: 10 }}>
            <thead>
              <tr>
                <th>Dimension</th>
                <th>Score</th>
                <th>Weight</th>
              </tr>
            </thead>
            <tbody>
              {DIMENSION_ORDER.map((dimension) => {
                const any = detail.results.some((row) => dimension in row.dimension_scores);
                const weight = detail.weights[dimension];
                if (!any) {
                  return (
                    <tr key={dimension}>
                      <td className="small">{data.dimensions[dimension] ?? dimension}</td>
                      <td className="tiny muted" colSpan={2}>
                        not measured
                      </td>
                    </tr>
                  );
                }
                const total = detail.results.reduce((acc, row) => {
                  const bucket = row.dimension_scores[dimension] as { passed: number; total: number; score: number } | undefined;
                  if (!bucket) return acc;
                  return { passed: acc.passed + bucket.passed, total: acc.total + bucket.total };
                }, { passed: 0, total: 0 });
                const score = total.total === 0 ? null : Math.round((total.passed / total.total) * 1000) / 10;
                return (
                  <tr key={dimension}>
                    <td className="small">{data.dimensions[dimension] ?? dimension}</td>
                    <td className="small">{score === null ? "-" : score + " (" + total.passed + "/" + total.total + " checks)"}</td>
                    <td className="tiny muted">{weight ? weight : "not weighted"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <div className="card-title" style={{ marginTop: 12 }}>Cases</div>
          <div className="stack" style={{ marginTop: 8 }}>
            {detail.results.map((row) => (
              <div key={row.result_id} className="panel panel-pad">
                <div className="between">
                  <div className="small">
                    {row.case?.title ?? row.case_id}
                    <span className="tiny muted"> · {row.status}</span>
                    {row.human_verdict ? <span className="tiny muted"> · human: {row.human_verdict}</span> : null}
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    <span className="tiny muted">{row.latency_ms ? row.latency_ms + " ms" : ""}</span>
                    <button className="btn btn-sm" onClick={() => void feedback(row.result_id, "good")}>
                      Good
                    </button>
                    <button className="btn btn-sm" onClick={() => void feedback(row.result_id, "bad")}>
                      Bad
                    </button>
                    <button className="btn btn-sm" onClick={() => setOpenCase(openCase === row.result_id ? null : row.result_id)}>
                      {openCase === row.result_id ? "Hide" : "Sample"}
                    </button>
                  </div>
                </div>
                {row.error ? <div className="tiny" style={{ marginTop: 4 }}>{row.error}</div> : null}
                {openCase === row.result_id ? (
                  <div className="stack" style={{ marginTop: 6 }}>
                    <div className="tiny muted">
                      {(row.check_details as { dimension: string; type: string; passed: boolean; detail: string }[])
                        .map((check) => (check.passed ? "PASS " : "FAIL ") + check.dimension + "/" + check.type + " (" + check.detail + ")")
                        .join(" · ")}
                    </div>
                    <pre className="mono" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{row.output ?? "no output"}</pre>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
          <div className="tiny muted" style={{ marginTop: 10 }}>
            Promotion is a separate owner action below the model list. A scorecard never changes routing by itself.
          </div>
        </div>
      ) : null}
    </Panel>
  );
}
