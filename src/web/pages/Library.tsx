import { useEffect, useState } from "react";
import { apiClient } from "../lib/api";
import { useApp } from "../lib/app";
import { EmptyState, Panel, Pill, Spinner } from "../components/ui";
import type { ReferenceRecord, ResearchSource } from "../../shared/types";

type UsageData = Awaited<ReturnType<typeof apiClient.usage>>;

function useProjectId(): string | null {
  const { bootstrap } = useApp();
  return bootstrap?.projects[0]?.id ?? null;
}

export function ResearchPage() {
  const projectId = useProjectId();
  const { toast } = useApp();
  const [sources, setSources] = useState<ResearchSource[]>([]);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (projectId) void apiClient.research(projectId).then((data) => setSources(data.sources));
  }, [projectId]);

  async function search() {
    if (!projectId || !query.trim()) return;
    setBusy(true);
    try {
      const result = await apiClient.researchSearch({ project_id: projectId, query: query.trim() });
      setNote(result.provider + ": " + result.note);
      setSources((await apiClient.research(projectId)).sources);
      toast("Saved " + result.saved.length + " sources", "ok");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Search failed", "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Research</h1>
          <div className="page-sub">Search results are leads. A source counts as verified only after the page is fetched.</div>
        </div>
      </div>
      <Panel className="panel-pad">
        <div className="row">
          <input
            className="input"
            value={query}
            placeholder="Motion references for a restrained SaaS launch film"
            onChange={(event) => setQuery(event.target.value)}
          />
          <button className="btn btn-primary" onClick={() => void search()} disabled={busy || !query.trim()}>
            {busy ? "Searching..." : "Search"}
          </button>
        </div>
        {note ? <div className="tiny muted" style={{ marginTop: 8 }}>{note}</div> : null}
      </Panel>
      <div className="stack" style={{ marginTop: 14 }}>
        {sources.map((source) => (
          <Panel key={source.id} className="panel-pad">
            <div className="between">
              <div style={{ minWidth: 0 }}>
                <div className="small">{source.title || source.domain}</div>
                <a className="tiny" href={source.url} target="_blank" rel="noreferrer noopener">
                  {source.url}
                </a>
              </div>
              <Pill tone={source.verification_status === "verified" ? "ok" : "warn"}>{source.verification_status}</Pill>
            </div>
          </Panel>
        ))}
        {!sources.length ? <EmptyState title="No sources yet" body="Run a search, or send a brief in the workspace and the researcher will collect sources." /> : null}
      </div>
    </div>
  );
}

export function ReferencesPage() {
  const projectId = useProjectId();
  const [references, setReferences] = useState<ReferenceRecord[]>([]);
  const [boards, setBoards] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    if (!projectId) return;
    void apiClient.references(projectId).then((data) => setReferences(data.references));
    void apiClient.moodboards(projectId).then((data) => setBoards(data.moodboards));
  }, [projectId]);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Reference library</h1>
          <div className="page-sub">
            {references.length} references · {boards.length} moodboards. Every card keeps its source URL and provenance.
          </div>
        </div>
      </div>
      {!references.length ? (
        <EmptyState
          title="No references saved"
          body="References are added from a run's research step or by hand. Nothing here is generated: each entry needs a real source URL."
        />
      ) : (
        <div className="ref-grid">
          {references.map((reference) => (
            <div key={reference.id} className="ref-card">
              <div className="ref-thumb">{reference.preview_image_url ? "preview" : "no preview"}</div>
              <div style={{ padding: 12 }}>
                <div className="small">{reference.title}</div>
                <div className="tiny muted">{reference.domain}</div>
                <div className="row wrap" style={{ marginTop: 6 }}>
                  <Pill tone={reference.verification_status === "verified" ? "ok" : "warn"}>{reference.verification_status}</Pill>
                  <Pill dot={false}>{reference.category}</Pill>
                </div>
                <a className="tiny" href={reference.source_url} target="_blank" rel="noreferrer noopener" style={{ marginTop: 8, display: "block" }}>
                  Open source
                </a>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function FilesPage() {
  const projectId = useProjectId();
  const { toast } = useApp();
  const [uploading, setUploading] = useState(false);

  async function upload(files: FileList | null) {
    if (!files || !projectId) return;
    setUploading(true);
    for (const file of Array.from(files)) {
      try {
        const presign = await apiClient.presignUpload({
          project_id: projectId,
          filename: file.name,
          mime_type: file.type || "application/octet-stream",
          byte_size: file.size,
        });
        await apiClient.uploadBody(presign.upload_url, file);
        await apiClient.completeUpload(presign.attachment_id);
        toast("Uploaded " + file.name, "ok");
      } catch (err) {
        toast(err instanceof Error ? err.message : "Upload failed", "err");
      }
    }
    setUploading(false);
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Files</h1>
          <div className="page-sub">Private R2 bucket. Files are served through the authenticated Worker only.</div>
        </div>
        <label className="btn btn-primary" style={{ cursor: "pointer" }}>
          {uploading ? "Uploading..." : "Upload file"}
          <input type="file" hidden multiple onChange={(event) => void upload(event.target.files)} />
        </label>
      </div>
      <EmptyState
        title="File manager"
        body="Uploads land in a private R2 bucket keyed by an opaque id. Attach a file from the composer to send it with a brief; images and sampled video frames are passed to the vision analyst when a vision model is verified."
      />
    </div>
  );
}

type QuotaPools = Awaited<ReturnType<typeof apiClient.quotaPools>>;
type Accounting = Awaited<ReturnType<typeof apiClient.accounting>>;

const POOL_STATE_TONE: Record<string, "ok" | "warn" | "err" | "info"> = {
  available: "ok",
  near_limit: "warn",
  exhausted: "err",
  unknown: "info",
};

function PoolCard({ pool }: { pool: QuotaPools["pools"][number] }) {
  const windowLabel = pool.window === "cycle" ? "30-day cycle" : pool.window;
  // The denominator is the ceiling that stops work last (the hard cap when one exists), so the
  // ratio never shows a numerator larger than its denominator. The soft stop is a labelled marker.
  const denominator = pool.hard_cap ?? pool.cap;
  const softStop = pool.hard_cap !== null && pool.cap !== null && pool.hard_cap !== pool.cap ? pool.cap : null;
  return (
    <Panel className="panel-pad" dir="ltr">
      <div className="between">
        <span className="card-title" dir="ltr">{pool.provider}</span>
        <Pill tone={POOL_STATE_TONE[pool.state] ?? "info"}>{pool.state.replace("_", " ")}</Pill>
      </div>
      <div className="small" style={{ marginTop: 8 }}>
        <span dir="ltr">{pool.used.toLocaleString()}</span>
        {denominator === null ? (
          <span className="muted"> / unknown cap</span>
        ) : (
          <span className="muted"> / <span dir="ltr">{denominator.toLocaleString()}</span></span>
        )}
        <span className="muted"> {pool.metric} this {windowLabel}</span>
      </div>
      {softStop !== null ? (
        <div className="tiny muted" style={{ marginTop: 4 }}>
          soft stop at <span dir="ltr">{softStop.toLocaleString()}</span> for ordinary work · hard cap{" "}
          <span dir="ltr">{(pool.hard_cap ?? 0).toLocaleString()}</span>
        </div>
      ) : null}
      <div className="tiny muted" style={{ marginTop: 4 }}>
        {pool.remaining === null ? "Remaining: unknown (the provider publishes no figure)" : "Remaining for ordinary work: " + pool.remaining.toLocaleString()}
        {pool.remaining_hard !== null && pool.hard_cap !== null && pool.hard_cap !== pool.cap
          ? " · at all: " + pool.remaining_hard.toLocaleString() + " of " + pool.hard_cap.toLocaleString() + " for critical work"
          : ""}
        {pool.reserved > 0 ? " · in flight " + pool.reserved.toLocaleString() : ""}
      </div>
      <div className="tiny muted" style={{ marginTop: 6 }}>{pool.note ?? ""}</div>
      <div className="tiny muted" style={{ marginTop: 6 }}>
        <span dir="ltr">{pool.window_key}</span>
        {pool.provider_blocked ? " · provider blocked: " + pool.provider_blocked : ""}
      </div>
    </Panel>
  );
}

type AccountingFilters = { since: string; provider: string; model: string; status: string; source: string };

const DEFAULT_FILTERS: AccountingFilters = { since: "7d", provider: "", model: "", status: "", source: "" };

const SINCE_DAYS: Record<string, number> = { "24h": 1, "7d": 7, "30d": 30, "90d": 90 };

/** Builds the query string for the accounting endpoint. Every filter is optional and additive. */
function accountingQuery(filters: AccountingFilters): string {
  const params = new URLSearchParams();
  const days = SINCE_DAYS[filters.since] ?? 7;
  params.set("since", new Date(Date.now() - days * 86_400_000).toISOString());
  if (filters.provider) params.set("provider", filters.provider);
  if (filters.model.trim()) params.set("model", filters.model.trim());
  if (filters.status) params.set("status", filters.status);
  if (filters.source) params.set("source", filters.source);
  return "?" + params.toString();
}

export function UsagePage() {
  const [data, setData] = useState<UsageData | null>(null);
  const [health, setHealth] = useState<{ configured: { openrouter: boolean; gemini: boolean; tavily: boolean }; provider_mode: string } | null>(null);
  const [pools, setPools] = useState<QuotaPools | null>(null);
  const [accounting, setAccounting] = useState<Accounting | null>(null);
  const [filters, setFilters] = useState<AccountingFilters>(DEFAULT_FILTERS);

  useEffect(() => {
    void apiClient.usage().then(setData);
    void apiClient.providersHealth().then(setHealth);
    void apiClient.quotaPools().then(setPools).catch(() => setPools(null));
  }, []);

  // The filters narrow the same provider_attempts aggregation; they never change what a total means.
  useEffect(() => {
    void apiClient
      .accounting(accountingQuery(filters))
      .then(setAccounting)
      .catch(() => setAccounting(null));
  }, [filters]);

  if (!data) return <div className="page"><Spinner label="Loading usage" /></div>;

  const providerOptions = Array.from(new Set((pools?.pools ?? []).map((pool) => pool.provider))).sort();

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Usage and quotas</h1>
          <div className="page-sub" dir="ltr">Every provider call is reserved before it is made and recorded after it finishes.</div>
        </div>
        <Pill tone={health?.provider_mode === "live" ? "ok" : "warn"}>{health?.provider_mode ?? "mock"} mode</Pill>
      </div>
      <div className="card-title" style={{ marginBottom: 8 }} dir="ltr">Provider quota pools (account level)</div>
      <div className="grid-3">
        {(pools?.pools ?? []).map((pool) => (
          <PoolCard key={pool.provider + pool.metric + pool.window} pool={pool} />
        ))}
      </div>
      {pools ? <div className="tiny muted" style={{ marginTop: 6 }} dir="ltr">{pools.note}</div> : null}

      {accounting ? (
        <Panel className="panel-pad" style={{ marginTop: 16 }} dir="ltr">
          <div className="between">
            <span className="card-title">Token accounting (source: provider_attempts)</span>
            <span className="tiny muted" dir="ltr" style={{ whiteSpace: "nowrap" }}>since {accounting.since.slice(0, 10)}</span>
          </div>
          <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
            <select
              className="input"
              style={{ width: 140 }}
              value={filters.since}
              aria-label="Time period"
              onChange={(e) => setFilters({ ...filters, since: e.target.value })}
            >
              <option value="24h">Last 24 hours</option>
              <option value="7d">Last 7 days</option>
              <option value="30d">Last 30 days</option>
              <option value="90d">Last 90 days</option>
            </select>
            <select
              className="input"
              style={{ width: 160 }}
              value={filters.provider}
              aria-label="Provider"
              onChange={(e) => setFilters({ ...filters, provider: e.target.value })}
            >
              <option value="">All providers</option>
              {providerOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <input
              className="input"
              style={{ width: 190 }}
              placeholder="Model id (exact)"
              value={filters.model}
              aria-label="Model"
              onChange={(e) => setFilters({ ...filters, model: e.target.value })}
            />
            <select
              className="input"
              style={{ width: 140 }}
              value={filters.status}
              aria-label="Status"
              onChange={(e) => setFilters({ ...filters, status: e.target.value })}
            >
              <option value="">All statuses</option>
              <option value="success">Success</option>
              <option value="failed">Failed</option>
              <option value="quota_error">Quota error</option>
            </select>
            <select
              className="input"
              style={{ width: 170 }}
              value={filters.source}
              aria-label="Usage source"
              onChange={(e) => setFilters({ ...filters, source: e.target.value })}
            >
              <option value="">All usage sources</option>
              <option value="provider">Provider-reported</option>
              <option value="estimated">Estimated</option>
              <option value="unknown">Unknown / not reported</option>
            </select>
            <button className="btn btn-sm" onClick={() => setFilters(DEFAULT_FILTERS)}>
              Reset
            </button>
          </div>
          <div className="tiny muted" style={{ marginTop: 6 }}>
            The filters narrow the same provider_attempts aggregation. They change which attempts are counted, never
            what a total means.
          </div>
          <div className="grid-3" style={{ marginTop: 10 }}>
            <div className="small">Attempts <span dir="ltr">{accounting.totals.attempts}</span></div>
            <div className="small">Succeeded <span dir="ltr">{accounting.totals.succeeded}</span></div>
            <div className="small">Failed <span dir="ltr">{accounting.totals.failed}</span></div>
            <div className="small">Prompt tokens <span dir="ltr">{accounting.totals.promptTokens.toLocaleString()}</span></div>
            <div className="small">Completion tokens <span dir="ltr">{accounting.totals.completionTokens.toLocaleString()}</span></div>
            <div className="small">Total reported <span dir="ltr">{accounting.totals.totalTokens.toLocaleString()}</span></div>
            <div className="small">Provider-reported attempts <span dir="ltr">{accounting.totals.providerReportedAttempts}</span></div>
            <div className="small">Estimated attempts <span dir="ltr">{accounting.totals.estimatedAttempts}</span></div>
            <div className="small">Unknown usage <span dir="ltr">{accounting.totals.unknownUsageAttempts}</span></div>
          </div>
          <div className="tiny muted" style={{ marginTop: 6 }}>
            Unknown usage splits two ways:{" "}
            {accounting.totals.unknownUsageAttempts - accounting.totals.usageCountedWithoutSourceAttempts} attempts
            recorded no usage at all, and {accounting.totals.usageCountedWithoutSourceAttempts} carry token counts whose
            source was never recorded. Those tokens are inside the totals above, but they are not provider-reported
            measurements, and no source is claimed for them.
          </div>
          <div className="tiny muted" style={{ marginTop: 10 }}>{accounting.note}</div>
        </Panel>
      ) : null}

      <Panel className="panel-pad" style={{ marginTop: 12 }} dir="ltr">
        <div className="card-title">How these numbers are counted</div>
        <ul className="small" style={{ marginTop: 8, paddingInlineStart: 18, lineHeight: 1.7 }}>
          <li>
            <strong>provider_attempts</strong> is the source for attempt-level provider usage: one row per provider
            attempt, including the ones that failed.
          </li>
          <li>
            <strong>usage_ledger</strong> tracks quota reservations and their settlement. It records what was set aside
            before a call, not what the call finally used.
          </li>
          <li>
            <strong>agent_runs</strong> tracks logical agent execution and the latest successful usage of each agent run.
          </li>
        </ul>
        <div className="tiny muted" style={{ marginTop: 8 }}>
          These three tables describe different things and are never added together to produce a token total. A
          provider-reported figure is a measurement; a gateway-reported figure comes from the gateway rather than the
          provider; an estimate is inferred from text length. Only provider-reported usage is measured.
        </div>
      </Panel>

      <div className="card-title" style={{ marginTop: 16, marginBottom: 8 }} dir="ltr">Ledger view (reservations)</div>
      <div className="grid-3">
        {data.providers.map((provider) => (
          <Panel key={provider.provider} className="panel-pad" dir="ltr">
            <div className="between">
              <span className="card-title">{provider.provider}</span>
              <Pill tone={provider.perDay && provider.usedToday >= provider.perDay ? "err" : "ok"}>
                {provider.usedToday}
                {provider.perDay ? " / " + provider.perDay : ""}
              </Pill>
            </div>
            <div className="tiny muted" style={{ marginTop: 6 }}>{provider.note}</div>
            <div className="tiny muted" style={{ marginTop: 6 }}>
              this minute {provider.usedThisMinute} / {provider.perMinuteLimit}
            </div>
          </Panel>
        ))}
      </div>

      <Panel className="panel-pad" style={{ marginTop: 16 }} dir="ltr">
        <div className="card-title" style={{ marginBottom: 10 }}>Recent calls</div>
        <table className="table">
          <thead>
            <tr>
              <th>Provider</th>
              <th>Model</th>
              <th>Status</th>
              <th>At</th>
            </tr>
          </thead>
          <tbody>
            {data.recent.map((row) => (
              <tr key={row.id}>
                <td className="small">{row.provider}</td>
                <td className="tiny muted">{row.model_id}</td>
                <td className="small">{row.status}</td>
                <td className="tiny muted">{String(row.reserved_at ?? "").slice(11, 19)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {data.recent.length === 0 ? <div className="small muted">No provider calls recorded yet.</div> : null}
      </Panel>
    </div>
  );
}

const SETTINGS_AR: Record<string, string> = {
  Settings: "الإعدادات",
  "Owner-only workspace. Appearance, language and privacy facts.": "مساحة عمل خاصة بالمالك. المظهر واللغة وبيانات الخصوصية.",
  Appearance: "المظهر",
  Language: "اللغة",
  Session: "الجلسة",
  "Workspace facts": "معلومات المساحة",
  Environment: "البيئة",
  "Provider mode": "وضع المزوّد",
  "Auth mode": "طريقة الدخول",
  Owner: "المالك",
  "Recent audit events": "أحدث أحداث السجل",
  "Change passcode": "تغيير رمز الدخول",
  "Current passcode": "رمز الدخول الحالي",
  "New passcode": "رمز الدخول الجديد",
  "Repeat new passcode": "أعد كتابة الرمز الجديد",
  Show: "إظهار",
  Hide: "إخفاء",
  "Saving...": "جارٍ الحفظ...",
  Empty: "فارغ",
  "Too short": "قصير جدًا",
  Weak: "ضعيف",
  Fair: "متوسط",
  Good: "جيد",
  Strong: "قوي",
  "Use at least 10 characters.": "استخدم 10 أحرف على الأقل.",
  "The two new passcodes do not match.": "الرمزان الجديدان غير متطابقين.",
  "Sign out": "تسجيل الخروج",
  Dark: "داكن",
  Light: "فاتح",
  "English LTR": "إنجليزي LTR",
  "Arabic RTL": "عربي RTL",
  "This is the passcode that opens the workspace. It is stored as a hash on the server and is never sent to a model provider.":
    "هذا هو رمز الدخول إلى المساحة. يُخزَّن كبصمة مشفّرة على الخادم ولا يُرسل أبدًا إلى أي مزوّد نماذج.",
  "Passcode changed. You stay signed in on this device; use the new passcode next time you sign in.":
    "تم تغيير رمز الدخول. أنت ما زلت مسجلاً على هذا الجهاز؛ استخدم الرمز الجديد في المرة القادمة.",
};

export function SettingsPage() {
  const { bootstrap, theme, setTheme, lang, setLang, signOut } = useApp();
  const tr = (text: string) => (lang === "ar" ? (SETTINGS_AR[text] ?? text) : text);
  const [audit, setAudit] = useState<{ action: string; target: string; created_at: string }[]>([]);

  useEffect(() => {
    void apiClient.audit().then((data) => setAudit(data.events));
  }, []);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">{tr("Settings")}</h1>
          <div className="page-sub">{tr("Owner-only workspace. Appearance, language and privacy facts.")}</div>
        </div>
      </div>
      <div className="grid-2">
        <Panel className="panel-pad">
          <div className="card-title">{tr("Appearance")}</div>
          <div className="row" style={{ marginTop: 10 }}>
            <button className={"btn " + (theme === "dark" ? "btn-primary" : "")} onClick={() => setTheme("dark")}>{tr("Dark")}</button>
            <button className={"btn " + (theme === "light" ? "btn-primary" : "")} onClick={() => setTheme("light")}>{tr("Light")}</button>
          </div>
          <div className="card-title" style={{ marginTop: 18 }}>{tr("Language")}</div>
          <div className="row" style={{ marginTop: 10 }}>
            <button className={"btn " + (lang === "en" ? "btn-primary" : "")} onClick={() => setLang("en")}>{tr("English LTR")}</button>
            <button className={"btn " + (lang === "ar" ? "btn-primary" : "")} onClick={() => setLang("ar")}>{tr("Arabic RTL")}</button>
          </div>
          {bootstrap?.app.auth_mode === "passcode" ? (
            <>
              <div className="card-title" style={{ marginTop: 18 }}>{tr("Session")}</div>
              <div className="row" style={{ marginTop: 10 }}>
                <button className="btn" onClick={() => void signOut()}>{tr("Sign out")}</button>
              </div>
            </>
          ) : null}
        </Panel>
        <Panel className="panel-pad">
          <div className="card-title">{tr("Workspace facts")}</div>
          <div className="stack small" style={{ marginTop: 10 }}>
            <div className="between"><span className="muted">{tr("Environment")}</span><span>{bootstrap?.app.environment}</span></div>
            <div className="between"><span className="muted">{tr("Provider mode")}</span><span>{bootstrap?.app.provider_mode}</span></div>
            <div className="between"><span className="muted">{tr("Auth mode")}</span><span>{bootstrap?.app.auth_mode}</span></div>
            <div className="between"><span className="muted">{tr("Owner")}</span><span>{bootstrap?.identity.email}</span></div>
          </div>
        </Panel>
      </div>
      {bootstrap?.app.auth_mode === "passcode" ? <PasscodePanel /> : null}
      <Panel className="panel-pad" style={{ marginTop: 16 }}>
        <div className="card-title">{tr("Recent audit events")}</div>
        {audit.length === 0 ? (
          <EmptyState title="No audit events yet" body="Actions such as runs, agent edits and provider tests are recorded here." />
        ) : (
          <table className="table" style={{ marginTop: 10 }}>
            <thead><tr><th>Action</th><th>Target</th><th>When</th></tr></thead>
            <tbody>
              {audit.slice(0, 25).map((event, index) => (
                <tr key={index}><td>{event.action}</td><td className="mono small">{event.target}</td><td className="muted small">{new Date(event.created_at).toLocaleString()}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </div>
  );
}

/** Passcode strength: length, mixed case, digits and symbols. The value never leaves this form. */
function passcodeStrength(value: string): { score: 0 | 1 | 2 | 3 | 4; label: string; hint: string } {
  if (!value) return { score: 0, label: "Empty", hint: "Use at least 10 characters." };
  let points = 0;
  if (value.length >= 10) points += 1;
  if (value.length >= 14) points += 1;
  if (/[a-z]/.test(value) && /[A-Z]/.test(value)) points += 1;
  if (/\d/.test(value)) points += 1;
  if (/[^A-Za-z0-9]/.test(value)) points += 1;
  const score = Math.min(4, Math.max(0, points - 1)) as 0 | 1 | 2 | 3 | 4;
  const labels = ["Too short", "Weak", "Fair", "Good", "Strong"];
  const hints = [
    "Use at least 10 characters.",
    "Add length or mix in a number.",
    "Add a capital letter or a symbol.",
    "Good. A symbol or more length makes it stronger.",
    "Strong passcode.",
  ];
  return { score, label: labels[score], hint: hints[score] };
}

function PasscodePanel() {
  const { lang } = useApp();
  const tr = (text: string) => (lang === "ar" ? (SETTINGS_AR[text] ?? text) : text);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const strength = passcodeStrength(next);
  const mismatch = confirm.length > 0 && confirm !== next;
  const canSubmit = current.length > 0 && next.length >= 10 && next === confirm && !busy;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      await apiClient.changePasscode(current, next);
      setCurrent("");
      setNext("");
      setConfirm("");
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The passcode was not changed");
    } finally {
      setBusy(false);
    }
  };

  const meters = ["meter-1", "meter-2", "meter-3", "meter-4"];

  return (
    <Panel className="panel-pad" style={{ marginTop: 16 }}>
      <div className="card-title">{tr("Change passcode")}</div>
      <p className="muted small" style={{ marginTop: 4 }}>
        {tr("This is the passcode that opens the workspace. It is stored as a hash on the server and is never sent to a model provider.")}
      </p>
      <form onSubmit={submit} className="stack" style={{ marginTop: 12, maxWidth: 420 }}>
        <label className="field">
          <span className="label">{tr("Current passcode")}</span>
          <input
            className="input"
            type={show ? "text" : "password"}
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="label">{tr("New passcode")}</span>
          <input
            className="input"
            type={show ? "text" : "password"}
            autoComplete="new-password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
          />
        </label>
        <div className="row" style={{ gap: 6, marginTop: -4 }}>
          {meters.map((cls, index) => (
            <span key={cls} className={"strength-bar " + (index < strength.score ? cls : "meter-off")} />
          ))}
          <span className="small muted">{tr(strength.label)}</span>
        </div>
        <p className="muted small" style={{ marginTop: -4 }}>{tr(strength.hint)}</p>
        <label className="field">
          <span className="label">{tr("Repeat new passcode")}</span>
          <input
            className="input"
            type={show ? "text" : "password"}
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </label>
        <div className="row" style={{ gap: 10 }}>
          <button className="btn btn-primary" type="submit" disabled={!canSubmit}>
            {busy ? tr("Saving...") : tr("Change passcode")}
          </button>
          <button className="btn" type="button" onClick={() => setShow((v) => !v)}>
            {show ? tr("Hide") : tr("Show")}
          </button>
        </div>
        {mismatch ? <p className="login-error">{tr("The two new passcodes do not match.")}</p> : null}
        {error ? <p className="login-error">{error}</p> : null}
        {done ? (
          <p className="small" style={{ color: "var(--ok, #2f9e6e)" }}>
            {tr("Passcode changed. You stay signed in on this device; use the new passcode next time you sign in.")}
          </p>
        ) : null}
      </form>
    </Panel>
  );
}
