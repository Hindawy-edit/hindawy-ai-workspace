// Shared domain types used by both the Worker API and the React client.

export const EXECUTION_MODES = [
  "auto",
  "full",
  "single",
  "research",
  "creative",
  "motion",
  "review",
  "custom",
] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export const RUN_STATUSES = [
  "queued",
  "planning",
  "running",
  "reviewing",
  "revision",
  "completed",
  "partial",
  "failed",
  "cancelled",
  "waiting_for_quota",
  "provider_unavailable",
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const TASK_STATUSES = [
  "queued",
  "running",
  "waiting",
  "completed",
  "failed",
  "revision_required",
  "skipped",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const EVENT_TYPES = [
  "run.created",
  "run.started",
  "run.planning",
  "run.completed",
  "run.partial",
  "run.failed",
  "run.cancelled",
  "task.created",
  "task.started",
  "task.waiting",
  "task.completed",
  "task.failed",
  "task.blocked",
  "task.revision_required",
  "agent.started",
  "agent.progress",
  "agent.message",
  "agent.completed",
  "agent.failed",
  "research.query",
  "source.found",
  "source.verified",
  "reference.created",
  "file.created",
  "review.started",
  "review.completed",
  "quota.warning",
  "source.rejected",
  "provider.degraded",
  "attachment.transmitted",
  "run.visual_task_added",
  "run.visual_task_unavailable",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export interface AgentEvent {
  event_id: string;
  sequence_id: number;
  run_id: string;
  conversation_id: string;
  ts: string;
  agent_id?: string | null;
  task_id?: string | null;
  type: EventType;
  payload: Record<string, unknown>;
}

export interface Project {
  id: string;
  workspace_id: string;
  name: string;
  description: string;
  status: "active" | "archived";
  created_at: string;
  updated_at: string;
}

export interface Conversation {
  id: string;
  project_id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface Message {
  id: string;
  conversation_id: string;
  run_id: string | null;
  role: "user" | "assistant" | "system" | "agent";
  agent_id: string | null;
  content: string;
  status: string;
  provider_mode: string | null;
  created_at: string;
  attachments?: Attachment[];
}

export interface Attachment {
  id: string;
  project_id: string;
  filename: string;
  mime_type: string;
  byte_size: number;
  kind: "image" | "video" | "pdf" | "document" | "text";
  status: "pending" | "ready" | "failed";
  created_at: string;
  url?: string;
}

/** The endpoint that answered an agent's most recent successful call, as recorded on its attempt row. */
export interface AgentLastAnswer {
  provider: string;
  model_id: string;
  endpoint_id: string | null;
  at: string;
}

export interface AgentRecord {
  id: string;
  slug: string;
  name: string;
  role: string;
  description: string;
  enabled: number;
  provider: string;
  model_id: string;
  fallback_models: string[];
  system_prompt: string;
  tools: string[];
  input_modalities: string[];
  output_contract: string;
  temperature: number;
  max_output_tokens: number;
  timeout_ms: number;
  retries: number;
  max_parallel: number;
  daily_request_budget: number;
  version: number;
  /** The canonical model this role is bound to. Routing prefers it before any other model. */
  canonical_model_id?: string;
  /**
   * The provider and model that actually answered this agent's most recent successful call. Null when
   * the agent has never had a successful call. `provider` and `model_id` above are the assigned
   * default, which a live call may not use: the agent's role chain is tried first.
   */
  last_answer?: AgentLastAnswer | null;
  last_health_status: string | null;
  last_health_at: string | null;
  created_at: string;
  updated_at: string;
}

/** One endpoint the app can actually call, as the registry page shows it. */
export interface RegistryEndpoint {
  endpoint_id: string;
  provider: string;
  model_id: string;
  canonical_model_id: string;
  display_name: string;
  enabled: boolean;
  billing_status: string;
  status: string;
  health: string;
  consecutive_failures: number;
  last_error: string | null;
  input_modalities: string[];
  lifecycle_status: string;
  roles: { role: string; position: number }[];
  classification: "primary" | "backup" | "conditional" | "disabled" | "retired" | "paused";
}

export interface ModelProfile {
  id: string;
  provider: string;
  model_id: string;
  label: string;
  prompt_price: number;
  completion_price: number;
  is_free: number;
  context_length: number;
  input_modalities: string[];
  output_modalities: string[];
  supported_parameters: string[];
  tool_calling: number;
  structured_output: number;
  streaming: number;
  status: string;
  last_verified_at: string | null;
  data_policy_note: string;
  allowed_roles: string[];
  synced_at: string;
  access_class: string;
  commercial_status: string;
  privacy_training: string;
  consent_required: number;
  enabled: number;
  fallback_model_ids: string[];
  source_url: string;
  units_per_day: number | null;
  unit_name: string;
}

export interface WorkflowRun {
  id: string;
  project_id: string;
  conversation_id: string;
  message_id: string;
  status: RunStatus;
  mode: ExecutionMode;
  provider_mode: string;
  plan: unknown;
  error: string | null;
  provider_calls: number;
  event_seq: number;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface AgentRun {
  id: string;
  run_id: string;
  task_id: string | null;
  agent_id: string;
  agent_name: string;
  model_id: string;
  provider: string;
  status: string;
  output: string;
  structured: unknown;
  citations: string[];
  tokens_prompt: number;
  tokens_completion: number;
  latency_ms: number;
  error: string | null;
  started_at: string;
  finished_at: string | null;
  /** The model the agent role is bound to, and whether this call ran somewhere else. */
  bound_model_id?: string | null;
  bound_model_name?: string | null;
  is_fallback?: boolean;
}

export interface Task {
  id: string;
  run_id: string;
  task_key: string;
  title: string;
  description: string;
  agent_id: string;
  status: TaskStatus;
  depends_on: string[];
  attempt: number;
  result_summary: string;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface ResearchSource {
  id: string;
  run_id: string | null;
  project_id: string | null;
  url: string;
  normalized_url: string;
  domain: string;
  title: string;
  snippet: string;
  verification_status: "unverified" | "verified" | "failed" | "unreachable";
  http_status: number | null;
  verified_at: string | null;
  provider: string;
  created_at: string;
}

export interface ReferenceRecord {
  id: string;
  project_id: string;
  source_id: string | null;
  title: string;
  source_url: string;
  domain: string;
  designer: string | null;
  studio: string | null;
  published_at: string | null;
  category: string;
  style_tags: string[];
  medium: string;
  discipline: string;
  preview_image_url: string | null;
  image_attribution: string | null;
  summary: string;
  observations: string;
  interpretation: string;
  confidence: number;
  verification_status: string;
  provenance: string;
  created_at: string;
}

export interface CanonicalModel {
  canonical_model_id: string;
  display_name: string;
  publisher: string;
  model_family: string;
  role_tags: string[];
  preferred_agent_role: string;
  input_modalities: string[];
  output_modalities: string[];
  context_window: number;
  license_or_terms_url: string;
  capability_notes: string;
  /** active, or inactive_user_replaced when the model was deliberately taken out of routing. */
  lifecycle_status?: string;
}

export interface ModelEndpoint {
  endpoint_id: string;
  canonical_model_id: string;
  provider_id: string;
  provider_model_id: string;
  protocol: string;
  billing_status: string;
  status: string;
  enabled: number;
  priority: number;
  input_modalities: string[];
  output_modalities: string[];
  supports_images?: number;
  supports_video?: number;
  supports_audio?: number;
  supports_tools?: number;
  supports_json_mode?: number;
  context_limit?: number;
  data_use_policy?: string;
  paused_reason?: string | null;
  paused_at?: string | null;
  consecutive_failures?: number;
  consecutive_successes?: number;
  retention_policy?: string;
  policy_source_url?: string;
  verified_at?: string | null;
  health_status?: string;
  last_error?: string;
  free_quota_type?: string;
  free_quota_limit?: number | null;
  video_duration_limit_seconds?: number | null;
  audio_duration_limit_seconds?: number | null;
  max_image_count?: number | null;
  quota_pool_id?: string;
  quota_note?: string;
}

export interface TeamModel {
  model: CanonicalModel;
  endpoints: ModelEndpoint[];
}

export interface AccountLimit {
  provider: string;
  bucket: string;
  perDay: number | null;
  perMinute: number;
  softPerDay: number | null;
  tokensPerDay: number | null;
  tokensPerMinute: number | null;
  unitsPerDay: number | null;
  unitName: string;
  note: string;
}

export interface UsageRow {
  id: string;
  provider: string;
  model_id: string;
  run_id: string | null;
  status: string;
  http_status: number | null;
  retry_count: number;
  latency_ms: number;
  tokens_prompt: number;
  tokens_completion: number;
  quota_metadata: string;
  reserved_at: string;
}

export interface PlanTask {
  key: string;
  title: string;
  description: string;
  agent_id: string;
  depends_on: string[];
  required_tools: string[];
  required_modalities: string[];
  acceptance_criteria: string[];
}

export interface RunPlan {
  intent: string;
  summary: string;
  tasks: PlanTask[];
  estimated_model_calls: number;
  acceptance_criteria: string[];
  needs_motion_analysis: boolean;
  needs_visual_analysis: boolean;
  notes: string;
}

export interface ApiErrorBody {
  error: { code: string; message: string; request_id: string; retriable: boolean };
}
