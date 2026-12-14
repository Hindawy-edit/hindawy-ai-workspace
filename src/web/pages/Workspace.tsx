import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { apiClient, type ConversationPayload, type UsageNotice } from "../lib/api";
import { useApp, useConversationStream } from "../lib/app";
import { EmptyState, Markdown, Pill, Spinner, StatusPill } from "../components/ui";
import { isRunActive, stageLineFromEvents, stageLineFromRun } from "../lib/stage";

const MODES = ["auto", "full", "single", "research", "creative", "motion", "review", "custom"];

/** Phone-width check for layout choices that CSS alone cannot make (which control goes where). */
function useIsMobile(): boolean {
  const [mobile, setMobile] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 720px)").matches);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 720px)");
    const onChange = () => setMobile(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return mobile;
}
const TERMINAL = ["run.completed", "run.partial", "run.failed", "run.cancelled"];

type RunAttempt = Awaited<ReturnType<typeof apiClient.runAttempts>>["attempts"][number];

/**
 * Phase 4.4: the bilingual copy for one usage notice.
 *
 * Both languages are shown together. A quota message is the wrong place to guess which language the
 * reader wants, and the interface toggle does not localise every surface yet.
 */
function noticeLines(notice: UsageNotice): { ar: string; en: string } | null {
  const provider = notice.exhausted_provider ?? "";
  const target = notice.moved_to;

  if (notice.kind === "failover" && target) {
    if (notice.reason === "provider_quota_exhausted") {
      return {
        ar: `وصلنا للحد الداخلي المسموح لمزود ${provider}. انتقل النظام إلى ${target.model} على ${target.provider} لأن حصته ما زالت متاحة.`,
        en: `We reached the internal limit for ${provider}. The system moved to ${target.model} on ${target.provider}, whose quota is still available.`,
      };
    }
    if (notice.reason === "provider_rate_limited") {
      return {
        ar: `مزود ${provider} يحدّ عدد الطلبات مؤقتًا. انتقل النظام إلى ${target.model} على ${target.provider}.`,
        en: `Provider ${provider} is temporarily rate limiting this account. The system moved to ${target.model} on ${target.provider}.`,
      };
    }
    if (notice.reason === "provider_error") {
      return {
        ar: `أعاد مزود ${notice.failed_provider ?? ""} خطأ في الخادم. انتقل النظام إلى ${target.model} على ${target.provider}.`,
        en: `Provider ${notice.failed_provider ?? ""} returned a server error. The system moved to ${target.model} on ${target.provider}.`,
      };
    }
    if (notice.reason === "model_unavailable") {
      return {
        ar: `الموديل ${notice.failed_model ?? ""} لم يعد متاحًا. انتقل النظام إلى ${target.model} على ${target.provider}.`,
        en: `Model ${notice.failed_model ?? ""} is no longer available. The system moved to ${target.model} on ${target.provider}.`,
      };
    }
    return {
      ar: `تغيّر مسار التنفيذ إلى ${target.model} على ${target.provider}.`,
      en: `The route changed to ${target.model} on ${target.provider}.`,
    };
  }

  if (notice.kind === "stopped") {
    if (notice.reason === "provider_quota_exhausted" || notice.reason === "no_qualified_free_model") {
      return {
        ar: notice.partial
          ? "وصلنا لحدود الاستخدام المتاحة للمزودين المجانيين. النتيجة الحالية جزئية، ولم يتم استخدام أي نموذج مدفوع."
          : "وصلنا لحدود الاستخدام المتاحة للمزودين المجانيين، ولم تبدأ أي مهمة. لم يتم استخدام أي نموذج مدفوع.",
        en: notice.partial
          ? "We reached the usage limits of the free providers. The current result is partial, and no paid model was used."
          : "We reached the usage limits of the free providers and no task could start. No paid model was used.",
      };
    }
    if (notice.reason === "provider_rate_limited") {
      return {
        ar: `مزود ${provider} يحدّ عدد الطلبات مؤقتًا. لم تكتمل المهمة، ولم يتم استخدام أي نموذج مدفوع.`,
        en: `Provider ${provider} is temporarily rate limiting this account. The task did not complete, and no paid model was used.`,
      };
    }
    if (notice.reason === "model_unavailable") {
      return {
        ar: `الموديل ${notice.failed_model ?? ""} لم يعد متاحًا لدى المزود ${provider}، ولم يوجد بديل مجاني مؤهل.`,
        en: `Model ${notice.failed_model ?? ""} is no longer available from ${provider}, and no qualified free replacement was found.`,
      };
    }
    if (notice.reason === "provider_error") {
      return {
        ar: `أعاد مزود ${notice.failed_provider ?? ""} خطأ في الخادم ولم يوجد بديل مجاني مؤهل. لم يتم استخدام أي نموذج مدفوع.`,
        en: `Provider ${notice.failed_provider ?? ""} returned a server error and no qualified free replacement was found. No paid model was used.`,
      };
    }
    if (notice.reason === "unsupported_modality") {
      return {
        ar: "لا يوجد نموذج مجاني يقبل هذا النوع من المدخلات. لم يتم استخدام أي نموذج مدفوع.",
        en: "No free model accepts this kind of input. No paid model was used.",
      };
    }
    return {
      ar: "توقف التنفيذ قبل اكتماله. لم يتم استخدام أي نموذج مدفوع.",
      en: "The run stopped before it finished. No paid model was used.",
    };
  }

  return null;
}

/**
 * Phase 4.4: says which provider ran out, where the work continued, and whether a retry helps.
 * The retry button appears only when the backend says retrying is meaningful, which it never is once
 * tasks have completed, because a retry starts a new run that would redo them.
 */
function UsageNoticeCard({ runId, onRetry }: { runId: string; onRetry: () => Promise<void> }) {
  const [notice, setNotice] = useState<UsageNotice | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setNotice(null);
    apiClient
      .usageNotice(runId)
      .then((res) => {
        if (live) setNotice(res);
      })
      .catch(() => {
        if (live) setNotice(null);
      });
    return () => {
      live = false;
    };
  }, [runId]);

  const lines = notice ? noticeLines(notice) : null;
  if (!notice || !lines) return null;

  return (
    <div className="panel panel-pad" style={{ marginBottom: 12 }}>
      <div className="between">
        <span className="card-title">{notice.kind === "failover" ? "Route changed" : "Run stopped"}</span>
        <Pill tone={notice.kind === "failover" ? "warn" : "err"} dot={false}>
          {notice.reason.replace(/_/g, " ")}
        </Pill>
      </div>
      <div className="small" dir="rtl" lang="ar" style={{ marginTop: 8, lineHeight: 1.8 }}>
        {lines.ar}
      </div>
      <div className="small" style={{ marginTop: 6 }}>
        {lines.en}
      </div>
      <div className="tiny muted" style={{ marginTop: 6 }}>
        {notice.retry_note}
      </div>
      {notice.partial ? (
        <div className="tiny muted" style={{ marginTop: 4 }}>
          Partial result kept: {notice.completed_tasks} task{notice.completed_tasks === 1 ? "" : "s"} completed.
        </div>
      ) : null}
      {notice.retry_meaningful ? (
        <div style={{ marginTop: 10 }}>
          <button
            className="btn btn-sm"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onRetry().finally(() => setBusy(false));
            }}
          >
            {busy ? "Retrying…" : "Retry this run"}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Phase 4.3: the provider attempt timeline for the newest run.
 *
 * Collapsed by default and fetched only when it is first opened. Each row is one provider call, so the
 * provider and model shown are the ones that actually answered rather than the configured primary.
 * The endpoint returns no prompts and no raw provider responses.
 */
function AttemptTimeline({ runId }: { runId: string }) {
  const [open, setOpen] = useState(false);
  const [attempts, setAttempts] = useState<RunAttempt[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setAttempts(null);
    setError(null);
  }, [runId]);

  useEffect(() => {
    if (!open || attempts) return;
    let live = true;
    apiClient
      .runAttempts(runId)
      .then((res) => {
        if (live) setAttempts(res.attempts);
      })
      .catch((err: unknown) => {
        if (live) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      live = false;
    };
  }, [open, attempts, runId]);

  const answered = attempts?.find((a) => a.status === "succeeded") ?? null;

  return (
    <details className="panel panel-pad" style={{ marginBottom: 12 }} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="card-title" style={{ cursor: "pointer" }}>
        Provider attempts{attempts ? ` · ${attempts.length}` : ""}
        {answered ? (
          <span className="tiny muted">
            {" · answered by "}
            <span dir="ltr">
              {answered.provider}/{answered.model}
            </span>
          </span>
        ) : null}
      </summary>
      <div className="tiny muted" style={{ margin: "8px 0" }}>
        One row per provider call. The provider and model shown are the ones that actually answered, not the configured
        primary. Prompts and raw provider responses are not shown here.
      </div>
      {error ? (
        <div className="tiny" style={{ color: "var(--error)" }}>
          {error}
        </div>
      ) : null}
      {!attempts && !error ? <div className="tiny muted">Loading attempts…</div> : null}
      <div className="stack">
        {(attempts ?? []).map((attempt) => (
          <div key={attempt.attempt_id} style={{ borderTop: "1px solid var(--border)", paddingTop: 8 }}>
            <div className="row wrap" style={{ gap: 6, alignItems: "center" }}>
              <span className="tiny muted">#{attempt.attempt_number}</span>
              <span className="small">{attempt.agent}</span>
              <StatusPill status={attempt.status} />
              <span className="tiny" dir="ltr" style={{ overflowWrap: "anywhere" }}>
                {attempt.provider}/{attempt.model}
              </span>
            </div>
            <div className="tiny muted" style={{ marginTop: 2 }}>
              {attempt.latency_ms === null ? "latency unknown" : attempt.latency_ms + " ms"}
              {" · prompt "}
              <span dir="ltr">{attempt.prompt_tokens.toLocaleString()}</span>
              {" · completion "}
              <span dir="ltr">{attempt.completion_tokens.toLocaleString()}</span>
              {attempt.http_status ? " · http " + attempt.http_status : ""}
            </div>
            <div className="tiny muted" style={{ marginTop: 2 }}>
              {"usage: "}
              {attempt.usage_source === "provider"
                ? "provider-reported"
                : attempt.usage_source === "estimated"
                  ? "estimated, not reported by the provider"
                  : "not reported"}
              {attempt.endpoint_id ? (
                <>
                  {" · endpoint "}
                  <span dir="ltr" style={{ overflowWrap: "anywhere" }}>
                    {attempt.endpoint_id}
                  </span>
                </>
              ) : null}
            </div>
            {attempt.failover_reason ? (
              <div className="tiny muted" style={{ marginTop: 2 }}>
                {"route changed: "}
                {attempt.failover_reason}
              </div>
            ) : null}
            {attempt.error_class ? (
              <div className="tiny" style={{ marginTop: 2, color: "var(--error)" }}>
                {attempt.error_class}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </details>
  );
}

export function WorkspacePage() {
  const { bootstrap, reload, toast } = useApp();
  const params = useParams();
  const [conversationId, setConversationId] = useState<string | null>(params.conversationId ?? null);
  const [payload, setPayload] = useState<ConversationPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [text, setText] = useState("");
  const [mode, setMode] = useState("auto");
  const [sending, setSending] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<{ id: string; filename: string; kind: string }[]>([]);
  // One entry per file while it uploads, so a failure shows next to the file instead of only as a toast.
  const [uploads, setUploads] = useState<{ key: string; filename: string; state: "uploading" | "failed"; error?: string }[]>([]);
  const [uploading, setUploading] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const atBottomRef = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const [hasNew, setHasNew] = useState(false);
  const stream = useConversationStream(conversationId);
  const isMobile = useIsMobile();

  useEffect(() => {
    if (!conversationId && bootstrap?.conversations.length) setConversationId(bootstrap.conversations[0].id);
  }, [bootstrap, conversationId]);

  const loadConversation = useCallback(
    async (id: string) => {
      setLoading(true);
      try {
        const data = await apiClient.conversation(id);
        setPayload(data);
        const running = data.runs.find((r) => ["queued", "planning", "running", "reviewing", "revision"].includes(r.status));
        if (running) {
          setActiveRunId(running.id);
          stream.subscribe(running.id, 0);
        }
      } catch (err) {
        toast(err instanceof Error ? err.message : "Could not load conversation", "err");
      } finally {
        setLoading(false);
      }
    },
    [stream, toast],
  );

  /** Phase 4.4: retry is offered only when the usage notice says it is meaningful. */
  async function retryLatestRun() {
    if (!latestRun || !conversationId) return;
    try {
      const started = await apiClient.retryRun(latestRun.id);
      setActiveRunId(started.run_id);
      await loadConversation(conversationId);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not retry the run", "err");
    }
  }

  useEffect(() => {
    if (!conversationId) return;
    void loadConversation(conversationId);
    atBottomRef.current = true;
    setAtBottom(true);
    setHasNew(false);
    const draft = localStorage.getItem("hw.draft." + conversationId);
    if (draft) setText(draft);
  }, [conversationId, loadConversation]);

  useEffect(() => {
    if (conversationId) localStorage.setItem("hw.draft." + conversationId, text);
  }, [text, conversationId]);

  // The message list is the only scrolling region. Follow new output only while the reader is
  // already at the bottom; if they scrolled up, keep their place and flag the jump button instead.
  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const bottom = distance < 48;
    atBottomRef.current = bottom;
    setAtBottom(bottom);
    if (bottom) setHasNew(false);
  }, []);

  const jumpToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    setHasNew(false);
  }, []);

  useEffect(() => {
    if (!atBottomRef.current) {
      setHasNew(true);
      return;
    }
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [payload?.messages.length, stream.events.length]);

  const terminalSeen = useMemo(
    () => stream.events.some((e) => TERMINAL.includes(e.type) && (!activeRunId || e.run_id === activeRunId)),
    [stream.events, activeRunId],
  );

  useEffect(() => {
    if (terminalSeen && conversationId) {
      void loadConversation(conversationId);
      void reload();
    }
  }, [terminalSeen, conversationId, loadConversation, reload]);

  const [view, setView] = useState<"chat" | "log">("chat");
  const latestRun = payload?.runs[0] ?? null;
  const runTasks = (payload?.tasks ?? []).filter((t) => !latestRun || t.run_id === latestRun.id);
  const runAgents = (payload?.agent_runs ?? []).filter((a) => !latestRun || a.run_id === latestRun.id);
  const runSources = (payload?.sources ?? []).filter((s) => !latestRun || s.run_id === latestRun.id);
  const stageLine =
    stageLineFromEvents(stream.events, activeRunId) ??
    (latestRun ? stageLineFromRun(latestRun, runTasks, runAgents) : null);
  const showStage = !!stageLine && isRunActive(latestRun?.status);

  async function handleFiles(files: FileList | null) {
    if (!files || !files.length) return;
    const projectId = payload?.conversation.project_id ?? bootstrap?.projects[0]?.id;
    if (!projectId) {
      toast("Create a project first", "err");
      return;
    }
    setUploading(true);
    for (const file of Array.from(files).slice(0, 4)) {
      const key = file.name + "-" + file.size + "-" + file.lastModified;
      setUploads((current) => [...current, { key, filename: file.name, state: "uploading" }]);
      try {
        const presign = await apiClient.presignUpload({
          project_id: projectId,
          filename: file.name,
          mime_type: file.type || "application/octet-stream",
          byte_size: file.size,
        });
        await apiClient.uploadBody(presign.upload_url, file);
        const completed = await apiClient.completeUpload(presign.attachment_id);
        setAttachments((current) => [
          ...current,
          { id: completed.attachment.id, filename: completed.attachment.filename, kind: completed.attachment.kind },
        ]);
        setUploads((current) => current.filter((entry) => entry.key !== key));
        toast("Attached " + completed.attachment.filename, "ok");
      } catch (err) {
        const message = err instanceof Error ? err.message : "Upload failed";
        setUploads((current) => current.map((entry) => (entry.key === key ? { ...entry, state: "failed", error: message } : entry)));
        toast(message, "err");
      }
    }
    setUploading(false);
  }

  async function send() {
    if (!conversationId || sending || uploading) return;
    if (!text.trim() && !attachments.length) return;
    setSending(true);
    try {
      const response = await apiClient.sendMessage({
        conversation_id: conversationId,
        text: text.trim(),
        mode,
        agent_ids: [],
        attachments: attachments.map((a) => ({ id: a.id })),
        idempotency_key: crypto.randomUUID(),
      });
      setActiveRunId(response.run_id);
      stream.subscribe(response.run_id, 0);
      setText("");
      setAttachments([]);
      setUploads((current) => current.filter((entry) => entry.state === "failed"));
      localStorage.removeItem("hw.draft." + conversationId);
      await loadConversation(conversationId);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Send failed", "err");
    } finally {
      setSending(false);
    }
  }

  async function cancel() {
    if (!activeRunId) return;
    try {
      await apiClient.cancelRun(activeRunId);
      toast("Run cancelled", "ok");
      if (conversationId) await loadConversation(conversationId);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Cancel failed", "err");
    }
  }

  const active = latestRun && ["queued", "planning", "running", "reviewing", "revision"].includes(latestRun.status);
  // Text or a file is enough to send; only an in-flight upload or a send blocks it.
  const canSend = !sending && !uploading && (text.trim().length > 0 || attachments.length > 0);

  if (!bootstrap) return <div className="page"><Spinner label="Loading workspace" /></div>;

  if (!conversationId || !payload) {
    return (
      <div className="page">
        <EmptyState
          title="No conversation yet"
          body="Create a project and a conversation to send your first brief. The workspace then plans, researches, analyses, reviews and answers inside this thread."
          action={
            <a className="btn btn-primary" href="/projects">
              Go to projects
            </a>
          }
        />
      </div>
    );
  }

  return (
    <div className="conv-shell" style={{ display: "flex", flex: 1, minHeight: 0 }}>
      <div className="main-col conv-main" style={{ minHeight: 0 }}>
        {/* The header sits above the message list, outside the scroll container: it stays put and
            stays reachable, and only the messages scroll under it. It is kept to one compact row
            on a phone so it cannot eat the top of the screen. */}
        <header className="conv-head">
            <div className="conv-head-row">
              <div className="conv-head-title">
                <div className="card-title conv-title">{payload.conversation.title}</div>
                <div className="tiny muted conv-sub">
                  {bootstrap.projects.find((p) => p.id === payload.conversation.project_id)?.name ?? "Project"} ·{" "}
                  {payload.messages.length} messages
                </div>
              </div>
              <div className="row wrap conv-head-actions">
                <div className="row" style={{ gap: 4 }}>
                  <button
                    className={"btn btn-sm" + (view === "chat" ? " btn-primary" : "")}
                    onClick={() => setView("chat")}
                  >
                    Chat
                  </button>
                  <button
                    className={"btn btn-sm" + (view === "log" ? " btn-primary" : "")}
                    onClick={() => setView("log")}
                  >
                    Log
                  </button>
                </div>
                {!isMobile && latestRun ? <StatusPill status={latestRun.status} /> : null}
                {!isMobile ? (
                  <Pill tone={bootstrap.app.provider_mode === "live" ? "ok" : "warn"}>
                    {bootstrap.app.provider_mode === "live" ? "live providers" : "fixture provider"}
                  </Pill>
                ) : null}
                {active && !isMobile ? (
                  <button className="btn btn-sm btn-danger" onClick={cancel}>
                    Stop run
                  </button>
                ) : null}
              </div>
            </div>
        </header>

        <div className="conv-body">
        <div
          className="scroll-thin conv-scroll"
          ref={scrollRef}
          onScroll={onScroll}
        >
          {loading && !payload.messages.length ? <Spinner label="Loading conversation" /> : null}

          {payload.messages.map((message) => (
            <div
              key={message.id}
              style={{ marginBottom: 16, display: "flex", justifyContent: message.role === "user" ? "flex-end" : "flex-start" }}
            >
              <div
                className="panel panel-pad"
                style={{
                  maxWidth: message.role === "user" ? "78%" : "92%",
                  width: message.role === "user" ? "auto" : "100%",
                  background: message.role === "user" ? "var(--bg-raised)" : "var(--bg-surface)",
                }}
              >
                <div className="between" style={{ marginBottom: 6 }}>
                  <div className="tiny muted">
                    {message.role === "user" ? "You" : "Workspace answer"}
                    {message.provider_mode ? " · " + message.provider_mode : ""}
                  </div>
                  <div className="tiny muted">{message.created_at.slice(11, 16)}</div>
                </div>
                {message.role === "user" ? (
                  <div style={{ fontSize: 13.5, whiteSpace: "pre-wrap" }}>{message.content}</div>
                ) : (
                  <Markdown text={message.content} />
                )}
                {message.attachments?.length ? (
                  <div className="row wrap" style={{ gap: 6, marginTop: message.content ? 8 : 0 }}>
                    {message.attachments.map((attachment) =>
                      String(attachment.mime_type).startsWith("image/") ? (
                        <a
                          key={attachment.id}
                          href={attachment.url ?? "/api/files/" + attachment.id}
                          target="_blank"
                          rel="noreferrer"
                          title={attachment.filename}
                        >
                          <img
                            src={attachment.url ?? "/api/files/" + attachment.id}
                            alt={attachment.filename}
                            style={{
                              display: "block",
                              width: 92,
                              height: 92,
                              objectFit: "cover",
                              borderRadius: 10,
                              border: "1px solid var(--border)",
                            }}
                          />
                        </a>
                      ) : (
                        <a
                          key={attachment.id}
                          className="pill"
                          href={attachment.url ?? "/api/files/" + attachment.id}
                          target="_blank"
                          rel="noreferrer"
                          style={{ textDecoration: "none", maxWidth: 240, overflow: "hidden", textOverflow: "ellipsis" }}
                          title={attachment.filename}
                        >
                          {attachment.filename} · {Math.max(1, Math.round((attachment.byte_size ?? 0) / 1024))} KB
                        </a>
                      ),
                    )}
                  </div>
                ) : null}
              </div>
            </div>
          ))}

          {view === "chat" && showStage && stageLine ? (
            <div className="tiny muted stage-line" style={{ margin: "2px 0 12px" }}>
              <span className="stage-dots">
                {stageLine.agent} {stageLine.action}
              </span>
            </div>
          ) : null}

          {view === "chat" ? (
            <div className="tiny muted" style={{ margin: "4px 0 12px" }}>
              Steps, models, timings and raw payloads are in the Log tab.
            </div>
          ) : null}

          {view === "log" ? (
            <>
          {isMobile ? (
            <div className="row wrap" style={{ gap: 6, marginBottom: 10 }}>
              {latestRun ? <StatusPill status={latestRun.status} /> : null}
              <Pill tone={bootstrap.app.provider_mode === "live" ? "ok" : "warn"}>
                {bootstrap.app.provider_mode === "live" ? "live providers" : "fixture provider"}
              </Pill>
            </div>
          ) : null}
          {latestRun?.plan ? (
            <details className="panel panel-pad" style={{ marginBottom: 12 }}>
              <summary className="card-title" style={{ cursor: "pointer" }}>
                Plan · {String((latestRun.plan as { intent?: string }).intent ?? "run")} · {runTasks.length} tasks
              </summary>
              <div className="small muted" style={{ margin: "8px 0" }}>
                {String((latestRun.plan as { summary?: string }).summary ?? "")}
              </div>
              <div className="stack">
                {runTasks.map((task) => (
                  <div key={task.id} className="between" style={{ borderTop: "1px solid var(--border)", paddingTop: 8 }}>
                    <div>
                      <div className="small">{task.title}</div>
                      <div className="tiny muted">{task.task_key}</div>
                    </div>
                    <StatusPill status={task.status} />
                  </div>
                ))}
              </div>
            </details>
          ) : null}

          {runAgents.map((agentRun) => (
            <div key={agentRun.id} className="agent-card" data-status={agentRun.status}>
              <div className="agent-head">
                <div className="agent-avatar">{agentRun.agent_name.slice(0, 2).toUpperCase()}</div>
                <div style={{ flex: 1 }}>
                  <div className="row wrap" style={{ gap: 6 }}>
                    <span className="card-title">{agentRun.agent_name}</span>
                    <Pill tone="accent" dot={false}>
                      {agentRun.provider}/{agentRun.model_id}
                    </Pill>
                    {agentRun.is_fallback ? (
                      <Pill tone="warn" dot={false}>
                        fallback · bound to {agentRun.bound_model_name || agentRun.bound_model_id}
                      </Pill>
                    ) : null}
                    {agentRun.status === "failed" && agentRun.error ? (
                      <div className="tiny" style={{ flexBasis: "100%", color: "var(--error)" }}>
                        {agentRun.error.slice(0, 240)}
                      </div>
                    ) : null}
                  </div>
                  <div className="tiny muted">
                    {agentRun.status} · {agentRun.latency_ms} ms
                  </div>
                </div>
                <StatusPill status={agentRun.status} />
              </div>
              {agentRun.output ? (
                <details style={{ marginTop: 8 }}>
                  <summary className="tiny muted" style={{ cursor: "pointer" }}>
                    Raw output · {agentRun.output.length} characters
                  </summary>
                  <pre
                    className="tiny scroll-thin"
                    style={{ marginTop: 6, maxHeight: 320, overflow: "auto", whiteSpace: "pre-wrap" }}
                  >
                    {agentRun.output}
                  </pre>
                </details>
              ) : null}
            </div>
          ))}

          {latestRun ? <UsageNoticeCard key={latestRun.id + ":notice"} runId={latestRun.id} onRetry={retryLatestRun} /> : null}

          {latestRun ? <AttemptTimeline key={latestRun.id} runId={latestRun.id} /> : null}

          {runSources.length ? (
            <div className="panel panel-pad" style={{ marginBottom: 12 }}>
              <div className="card-title">Sources: {runSources.length} collected, {runSources.filter((s) => s.verification_status === "verified").length} verified</div>
              <div className="stack" style={{ marginTop: 8 }}>
                {runSources.map((source) => (
                  <div key={source.id} className="between">
                    <span className="small">{source.title}</span>
                    <Pill tone={source.verification_status === "verified" ? "ok" : "warn"}>{source.verification_status}</Pill>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

            </>
          ) : null}

          <div ref={bottomRef} />
        </div>
          {!atBottom ? (
            <button
              className="scroll-jump"
              onClick={jumpToBottom}
              aria-label={hasNew ? "Jump to the newest message" : "Scroll to the bottom"}
              title={hasNew ? "New output below" : "Scroll to the bottom"}
            >
              <span aria-hidden="true">↓</span>
              {hasNew ? <span className="scroll-jump-dot" aria-hidden="true" /> : null}
            </button>
          ) : null}
        </div>

        <div className="composer">
          <div className="composer-box">
            <textarea
              className="composer-textarea"
              placeholder="Describe the brief. Enter sends, Shift+Enter adds a line."
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void send();
                }
              }}
              aria-label="Message"
            />
            <div className="composer-row">
              <select className="select" style={{ width: 140 }} value={mode} onChange={(event) => setMode(event.target.value)} aria-label="Execution mode">
                {MODES.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
              <label className="btn btn-sm" style={{ cursor: "pointer" }}>
                {uploading ? "Uploading..." : "Attach"}
                <input
                  type="file"
                  hidden
                  multiple
                  accept="image/*,video/*,application/pdf,text/plain,text/markdown"
                  onChange={(event) => void handleFiles(event.target.files)}
                />
              </label>
              {attachments.map((attachment) => (
                <Pill key={attachment.id} tone="info">
                  {attachment.filename}
                </Pill>
              ))}
              {uploads.map((upload) => (
                <Pill key={upload.key} tone={upload.state === "failed" ? "err" : "warn"}>
                  {upload.filename} · {upload.state === "failed" ? "failed: " + (upload.error ?? "upload failed") : "uploading"}
                </Pill>
              ))}
              <span style={{ flex: 1 }} />
              {active && isMobile ? (
                <button className="btn btn-sm btn-danger" onClick={cancel}>
                  Stop run
                </button>
              ) : null}
              <span className="tiny muted conv-enter-hint">Enter sends</span>
              <button className="btn btn-primary" onClick={() => void send()} disabled={!canSend}>
                {sending ? "Sending..." : "Send"}
              </button>
            </div>
          </div>
        </div>
      </div>

      <aside className="rail" aria-label="Run activity">
        <div className="nav-section">Run activity</div>
        {latestRun ? (
          <div className="stack">
            <div className="between">
              <span className="small muted">Run</span>
              <StatusPill status={latestRun.status} />
            </div>
            <div className="tiny muted">{latestRun.id}</div>
            <div className="tiny muted">
              mode {latestRun.mode} · {latestRun.provider_calls} model calls · stream {stream.status}
            </div>
          </div>
        ) : (
          <div className="small muted">No run yet in this conversation.</div>
        )}

        <div className="nav-section">Agents in this run</div>
        <div className="stack">
          {runAgents.length ? (
            runAgents.map((agentRun) => (
              <div key={agentRun.id} className="between">
                <div>
                  <div className="small">{agentRun.agent_name}</div>
                  <div className="tiny muted">{agentRun.model_id}</div>
                  {agentRun.is_fallback ? (
                    <div className="tiny" style={{ color: "var(--warn, #d99a2b)" }}>
                      fallback · bound to {agentRun.bound_model_name || agentRun.bound_model_id}
                    </div>
                  ) : null}
                </div>
                <StatusPill status={agentRun.status} />
              </div>
            ))
          ) : (
            <div className="small muted">Agents appear here once the run starts.</div>
          )}
        </div>

        <div className="nav-section">Requests today (our reservation log)</div>
        <div className="stack">
          {bootstrap.usage.map((usage) => (
            <div key={usage.provider} className="between">
              <span className="small">{usage.provider}</span>
              <span className="tiny muted">
                {usage.usedToday}
                {usage.perDay ? " / " + usage.perDay : " tracked"}
              </span>
            </div>
          ))}
        </div>

        <div className="nav-section">Event timeline</div>
        <div className="timeline">
          {stream.events.slice(-14).map((event) => (
            <div
              key={event.event_id}
              className="timeline-item"
              data-tone={event.type.includes("failed") ? "err" : event.type.includes("completed") ? "ok" : "accent"}
            >
              <div className="small">{event.type}</div>
              <div className="tiny muted">{event.ts.slice(11, 19)}</div>
            </div>
          ))}
          {!stream.events.length ? <div className="small muted">Waiting for events.</div> : null}
        </div>
      </aside>
    </div>
  );
}
