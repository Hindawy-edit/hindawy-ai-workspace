import type { AccountLimit, RegistryEndpoint, AgentEvent, AgentRecord, CanonicalModel, Message, ModelEndpoint, ModelProfile, Project, ReferenceRecord, ResearchSource, UsageRow, WorkflowRun, AgentRun, Task, Conversation } from "../../shared/types";

export class ApiClientError extends Error {
  code: string;
  status: number;
  retriable: boolean;
  constructor(code: string, message: string, status: number, retriable: boolean) {
    super(message);
    this.code = code;
    this.status = status;
    this.retriable = retriable;
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch("/api" + path, {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
    credentials: "same-origin",
  });
  if (!res.ok) {
    let body: { error?: { code?: string; message?: string; retriable?: boolean } } = {};
    try {
      body = await res.json();
    } catch {
      body = {};
    }
    throw new ApiClientError(
      body.error?.code ?? "request_failed",
      body.error?.message ?? "Request failed with status " + res.status,
      res.status,
      body.error?.retriable ?? false,
    );
  }
  return (await res.json()) as T;
}

export interface BenchmarkRun {
  benchmark_run_id: string;
  suite_id: string;
  endpoint_id: string;
  canonical_model_id: string | null;
  provider: string;
  provider_model_id: string;
  status: string;
  total_cases: number;
  scored_cases: number;
  skipped_cases: number;
  error_cases: number;
  weighted_score: number | null;
  availability: number | null;
  median_latency_ms: number | null;
  tokens_per_scored_case: number | null;
  recommendation: string | null;
  recommendation_reason: string | null;
  blocked_reason: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface Bootstrap {
  app: { name: string; environment: string; provider_mode: string; auth_mode: string };
  identity: { email: string; source: string };
  projects: Project[];
  conversations: Conversation[];
  agents: Pick<AgentRecord, "id" | "slug" | "name" | "role" | "enabled" | "provider" | "model_id" | "last_health_status">[];
  runs: { id: string; status: string; mode: string; conversation_id: string; created_at: string }[];
  usage: {
    provider: string;
    usedToday: number;
    perDay: number | null;
    usedThisMinute: number;
    perMinuteLimit: number;
    remainingToday: number | null;
    note: string;
  }[];
}

export interface ConversationPayload {
  conversation: Conversation;
  messages: Message[];
  runs: WorkflowRun[];
  tasks: Task[];
  agent_runs: AgentRun[];
  sources: ResearchSource[];
}

/** Phase 4.4: the structured reason behind a route change or a stop, plus whether a retry is useful. */
export interface UsageNotice {
  run_id?: string;
  source?: string;
  kind: "none" | "failover" | "stopped";
  reason:
    | "none"
    | "provider_quota_exhausted"
    | "provider_rate_limited"
    | "model_unavailable"
    | "no_qualified_free_model"
    | "unsupported_modality"
    | "provider_error";
  exhausted_provider: string | null;
  failed_provider: string | null;
  moved_to: { provider: string; model: string } | null;
  failed_model: string | null;
  partial: boolean;
  completed_tasks: number;
  retry_meaningful: boolean;
  retry_note: string;
}

export const apiClient = {
  login: (passcode: string) =>
    api<{ authenticated: boolean }>("/auth/login", { method: "POST", body: JSON.stringify({ passcode }) }),
  logout: () => api<{ authenticated: boolean }>("/auth/logout", { method: "POST" }),
  session: () => api<{ authenticated: boolean; mode: string }>("/auth/session"),
  changePasscode: (current: string, next: string) =>
    api<{ changed: boolean; session_kept: boolean }>("/auth/passcode", {
      method: "POST",
      body: JSON.stringify({ current, next }),
    }),
  passcodeState: () => api<{ custom: boolean; min_length: number }>("/auth/passcode"),
  bootstrap: () => api<Bootstrap>("/bootstrap"),
  projects: () => api<{ projects: Project[] }>("/projects"),
  createProject: (body: { name: string; description?: string }) =>
    api<{ project: Project }>("/projects", { method: "POST", body: JSON.stringify(body) }),
  patchProject: (id: string, body: Record<string, unknown>) =>
    api<{ project: Project }>("/projects/" + id, { method: "PATCH", body: JSON.stringify(body) }),
  project: (id: string) =>
    api<{ project: Project; conversations: Conversation[]; references: ReferenceRecord[]; sources: ResearchSource[] }>(
      "/projects/" + id,
    ),
  conversations: () => api<{ conversations: Conversation[] }>("/conversations"),
  createConversation: (body: { project_id: string; title?: string }) =>
    api<{ conversation: Conversation }>("/conversations", { method: "POST", body: JSON.stringify(body) }),
  conversation: (id: string) => api<ConversationPayload>("/conversations/" + id),
  sendMessage: (body: Record<string, unknown>) =>
    api<{ run_id: string; message_id: string; status: string; provider_mode: string }>("/messages", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  runEvents: (runId: string, after = 0) =>
    api<{ events: AgentEvent[]; count: number }>("/runs/" + runId + "/events?after=" + after),
  runAttempts: (runId: string) =>
    api<{
      run_id: string;
      source: string;
      attempts: {
        attempt_id: string;
        attempt_number: number;
        agent: string;
        agent_role: string | null;
        provider: string;
        model: string;
        endpoint_id: string | null;
        status: string;
        http_status: number | null;
        latency_ms: number | null;
        prompt_tokens: number;
        completion_tokens: number;
        usage_source: string;
        failover_reason: string;
        error_class: string;
        created_at: string;
      }[];
    }>("/runs/" + runId + "/attempts"),
  usageNotice: (runId: string) => api<UsageNotice>("/runs/" + runId + "/usage-notice"),
  cancelRun: (runId: string) => api<{ status: string }>("/runs/" + runId + "/cancel", { method: "POST", body: "{}" }),
  retryRun: (runId: string) => api<{ run_id: string }>("/runs/" + runId + "/retry", { method: "POST", body: "{}" }),
  agents: () => api<{ agents: AgentRecord[] }>("/agents"),
  patchAgent: (id: string, body: Record<string, unknown>) =>
    api<{ agent: AgentRecord }>("/agents/" + id, { method: "PATCH", body: JSON.stringify(body) }),
  testAgent: (id: string) =>
    api<{ status: string; output?: string; error?: string; provider?: string; model?: string; latency_ms?: number }>(
      "/agents/" + id + "/test",
      { method: "POST", body: "{}" },
    ),
  models: (params = "") => api<{ models: ModelProfile[]; count: number }>("/models" + params),
  modelsRegistry: () =>
    api<{
      endpoints: RegistryEndpoint[];
      providers: { provider: string; endpoints: RegistryEndpoint[] }[];
      counts: { total: number; primary: number; backup: number; conditional: number; disabled: number; retired: number; paused: number };
    }>("/models/registry"),
  syncModels: (provider = "openrouter") =>
    api<{ provider: string; discovered: number; free: number; stored: number; at: string }>("/models/sync", {
      method: "POST",
      body: JSON.stringify({ provider }),
    }),
  testModel: (modelId: string, capabilities: string[]) =>
    api<{ model_id: string; results: { capability: string; status: string; detail: string; latency_ms: number }[] }>(
      "/models/test",
      { method: "POST", body: JSON.stringify({ model_id: modelId, capabilities }) },
    ),
  modelTeam: () =>
    api<{
      models: { model: CanonicalModel; endpoints: ModelEndpoint[] }[];
      accounts: AccountLimit[];
      usage: Bootstrap["usage"];
      consent: { value: string; note: string };
      paid_calls_enabled: boolean;
      policy: Record<string, unknown>;
      hydrogen: { enabled: boolean; max_calls_per_run: number; hard_max: number; used_last_24h: number };
    }>("/model-team"),
  patchEndpoint: (endpointId: string, body: { enabled?: boolean; priority?: number; billing_status?: string }) =>
    api<{ endpoint: ModelEndpoint }>("/model-team/endpoints/" + endpointId, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  testEndpoint: (endpointId: string) =>
    api<{ endpoint_id: string; provider: string; model: string; status: string; detail: string; latency_ms: number; http_status: number | null }>(
      "/model-team/endpoints/" + endpointId + "/test",
      { method: "POST", body: "{}" },
    ),
  modelPolicy: () =>
    api<{
      free_only: { allowPaidModels: boolean; paidFallback: boolean; maxSpendUsd: number; rejectTrialOnlyInProduction: boolean };
      hydrogen: { enabled: boolean; max_calls_per_run: number; hard_max: number; used_last_24h: number; quota_note: string; quota_known: boolean };
      production: boolean;
      limits: Record<
        string,
        {
          perDay: number | null;
          perMinute: number;
          softPerDay?: number;
          tokensPerMinute?: number;
          tokensPerDay?: number;
          unitsPerDay?: number;
          unitName?: string;
          note: string;
        }
      >;
      providers: Bootstrap["usage"];
    }>("/models/policy"),
  patchModelPolicy: (body: { provider: string; model_id: string; enabled?: boolean; access_class?: string; commercial_status?: string }) =>
    api<{ model: ModelProfile | null }>("/models/policy", { method: "PATCH", body: JSON.stringify(body) }),
  usage: () =>
    api<{
      providers: Bootstrap["usage"];
      recent: UsageRow[];
      limits: Record<string, { perDay: number | null; perMinute: number; note: string }>;
    }>("/usage"),
  quotaPools: () =>
    api<{
      pools: {
        provider: string;
        metric: string;
        window: string;
        window_key: string;
        used: number;
        reserved: number;
        cap: number | null;
        remaining: number | null;
        hard_cap: number | null;
        remaining_hard: number | null;
        state: string;
        provider_blocked: string | null;
        updated_at: string | null;
        note?: string;
      }[];
      blocked: { provider: string; reason: string }[];
      source: string;
      note: string;
      generated_at: string;
    }>("/quota/pools"),
  accounting: (query = "") =>
    api<{
      source: string;
      note: string;
      since: string;
      totals: {
        attempts: number;
        succeeded: number;
        failed: number;
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
        providerReportedAttempts: number;
        estimatedAttempts: number;
        unknownUsageAttempts: number;
        usageCountedWithoutSourceAttempts: number;
      };
    }>("/accounting/summary" + query),
  providersHealth: () =>
    api<{
      providers: { id: string; name: string; status: string; free_tier_note: string }[];
      configured: { openrouter: boolean; gemini: boolean; tavily: boolean };
      provider_mode: string;
      history: { provider: string; status: string; checked_at: string; message: string }[];
    }>("/providers/health"),
  research: (projectId: string) => api<{ sources: ResearchSource[] }>("/research?project_id=" + projectId),
  researchSearch: (body: { project_id: string; query: string; domains?: string[] }) =>
    api<{ provider: string; note: string; results: unknown[]; saved: ResearchSource[] }>("/research/search", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  references: (projectId: string) => api<{ references: ReferenceRecord[] }>("/references?project_id=" + projectId),
  createReference: (body: Record<string, unknown>) =>
    api<{ reference: ReferenceRecord }>("/references", { method: "POST", body: JSON.stringify(body) }),
  moodboards: (projectId: string) =>
    api<{
      moodboards: { id: string; name: string; description: string }[];
      items: { moodboard_id: string; reference_id: string }[];
    }>("/moodboards?project_id=" + projectId),
  createMoodboard: (body: { project_id: string; name: string }) =>
    api<{ moodboard: { id: string; name: string } }>("/moodboards", { method: "POST", body: JSON.stringify(body) }),
  presignUpload: (body: { project_id: string; filename: string; mime_type: string; byte_size: number }) =>
    api<{ attachment_id: string; upload_url: string }>("/uploads/presign", { method: "POST", body: JSON.stringify(body) }),
  uploadBody: async (uploadUrl: string, file: File) => {
    const res = await fetch(uploadUrl, { method: "PUT", body: file, headers: { "content-type": file.type } });
    if (!res.ok) throw new ApiClientError("upload_failed", "Upload failed with status " + res.status, res.status, true);
    return (await res.json()) as { attachment_id: string; bytes: number };
  },
  completeUpload: (attachmentId: string) =>
    api<{ attachment: { id: string; filename: string; kind: string } }>("/uploads/complete", {
      method: "POST",
      body: JSON.stringify({ attachment_id: attachmentId }),
    }),
  benchmarks: () =>
    api<{
      suites: {
        suite_id: string;
        suite_key: string;
        name: string;
        capability: string;
        version: number;
        description: string;
        default_role: string;
        min_cases: number;
        recommended_cases: number;
        cases_note: string;
        case_count: number;
        last_run: BenchmarkRun | null;
      }[];
      endpoints: (ModelEndpoint & { display_name: string; lifecycle_status: string })[];
      runs: BenchmarkRun[];
      coverage: { suite_id: string; endpoint_id: string; benchmark_run_id: string; weighted_score: number | null; recommendation: string | null; status: string; created_at: string }[];
      weights: { role_key: string; weights: Record<string, number>; note: string }[];
      dimensions: Record<string, string>;
      run_dimensions: string[];
      unmeasured_dimensions: string[];
    }>("/benchmarks"),
  benchmarkRun: (id: string) =>
    api<{
      run: BenchmarkRun;
      suite: { suite_id: string; suite_key: string; name: string; version: number; default_role: string; min_cases: number; recommended_cases: number };
      weights: Record<string, number>;
      results: {
        result_id: string;
        case_id: string;
        status: string;
        output: string | null;
        latency_ms: number | null;
        dimension_scores: Record<string, { passed: number; total: number; score: number }>;
        check_details: unknown[];
        error: string | null;
        human_verdict: string | null;
        case: { title: string; input: string } | null;
      }[];
    }>("/benchmarks/runs/" + id),
  createBenchmarkRun: (body: { suite_id: string; endpoint_id: string }) =>
    api<{ run: BenchmarkRun }>("/benchmarks/runs", { method: "POST", body: JSON.stringify(body) }),
  stepBenchmarkRun: (id: string, maxCases = 3) =>
    api<{ run: BenchmarkRun; executed: number; done: boolean; blocked: string | null }>("/benchmarks/runs/" + id + "/step", {
      method: "POST",
      body: JSON.stringify({ max_cases: maxCases }),
    }),
  benchmarkFeedback: (resultId: string, verdict: "good" | "bad" | null, note: string | null) =>
    api<{ saved: boolean }>("/benchmarks/results/" + resultId + "/feedback", {
      method: "POST",
      body: JSON.stringify({ verdict, note }),
    }),
  resumeEndpoint: (endpointId: string) =>
    api<{ resumed: boolean; reason: string; state: Record<string, unknown> | null }>("/model-team/endpoints/" + endpointId + "/resume", {
      method: "POST",
      body: "{}",
    }),
  setModelLifecycle: (modelId: string, status: string, reason?: string) =>
    api<{ model_id: string; display_name: string; previous: string; status: string }>("/model-team/models/" + modelId + "/lifecycle", {
      method: "PATCH",
      body: JSON.stringify({ status, reason }),
    }),
  audit: () => api<{ events: { action: string; actor: string; target: string; created_at: string }[] }>("/audit"),
  health: () => api<{ status: string; provider_mode: string; environment: string }>("/health"),
};
