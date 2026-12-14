import type { Env } from "../env";
import type { AgentRecord } from "../../shared/types";
import type { ChatMessage } from "../providers/types";
import { ProviderError } from "../providers/types";
import { getProvider, isMockMode } from "../providers";
import { assertModelAllowed } from "../registry";
import { assertZeroSpendRoute } from "../routing/guard";
import { blockProvider, reserveCall, settleCall, takeAttemptSlot, type Reservation } from "../quota";
import { acquirePoolSlot, laneFor, releasePoolSlot } from "../routing/pool";
import { attemptUsageFrom, type NormalizedUsage } from "../providers/usage";
import { classifyRouteFailure, describeOutcome } from "../routing/outcomes";
import { classifyProviderError, isReasoningWithoutContent } from "../providers/error_classes";
import { logActivity } from "../observability/activity";
import { chooseRoute } from "../routing/select";
import { chooseEndpointRoute } from "../registry/team";
import { loadRoleRoute, roleForAgentRole, type RoleKey } from "../routing/roles";
import { assertHydrogenBudget, complexityFromPlan } from "../routing/hydrogen";
import { markEndpointUnavailable, recordEndpointFailure, recordEndpointSuccess } from "../registry/circuit";
import { HYDROGEN_MODEL_ID, type RouteMode } from "../routing/policy";
import { ApiError } from "../lib/errors";
import { nowIso, prefixed } from "../lib/ids";
import { run } from "../db";

export interface PromptSections {
  system: number;
  sources: number;
  prior_outputs: number;
  task_text: number;
  feedback: number;
  brief: number;
  other: number;
  total: number;
}

/**
 * Section sizes for a call whose prompt is one system block plus one user block (planner, review,
 * synthesis, evaluation). Task calls pass their own finer breakdown from `engine.ts`.
 */
export function promptSectionsFor(system: string, user: string, extra: Partial<PromptSections> = {}): PromptSections {
  const sections: PromptSections = {
    system: system.length,
    sources: 0,
    prior_outputs: 0,
    task_text: user.length,
    feedback: 0,
    brief: 0,
    other: 0,
    total: 0,
    ...extra,
  };
  sections.total = sections.system + sections.sources + sections.prior_outputs + sections.task_text + sections.feedback + sections.brief + sections.other;
  return sections;
}

/**
 * Section sizes for a prompt assembled from named parts joined with a blank line. Separator
 * characters are counted in `other`, so `total` always equals the system block plus the real
 * prompt length. An estimate that silently drops characters is one we would have to distrust.
 */
export function promptSectionsFromParts(
  system: string,
  parts: { section: "sources" | "prior_outputs" | "task_text" | "feedback" | "brief" | "other"; text: string }[],
): PromptSections {
  const sections: PromptSections = {
    system: system.length,
    sources: 0,
    prior_outputs: 0,
    task_text: 0,
    feedback: 0,
    brief: 0,
    other: 0,
    total: 0,
  };
  let bodyChars = 0;
  for (const part of parts) {
    if (!part.text) continue;
    sections[part.section] += part.text.length;
    bodyChars += part.text.length;
  }
  const promptChars = parts
    .filter((p) => p.text)
    .map((p) => p.text)
    .join("\n\n").length;
  sections.other += promptChars - bodyChars;
  sections.total = sections.system + promptChars;
  return sections;
}

/**
 * Rough token estimate, used only when a provider reports no usage. Arabic script costs about 1.45
 * characters per token where Latin text costs about four: measured on three Arabic runs, which came
 * back at 1.45, 1.40 and 1.41 characters per provider-reported prompt token. A single chars/4 rule
 * under-counted those prompts by nearly half. Provider-reported usage always wins over this.
 */
export function estimateTokens(text: string): number {
  let wide = 0;
  let narrow = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code > 0x058f) wide += 1;
    else narrow += 1;
  }
  return Math.max(1, Math.round(narrow / 4 + wide / 1.5));
}

export interface CallAgentInput {
  runId: string;
  taskId?: string | null;
  /** Character size of each prompt section, recorded on the attempt row for token accounting. */
  promptSections?: PromptSections;
  agent: AgentRecord;
  messages: ChatMessage[];
  fixture?: Record<string, unknown>;
  json?: boolean;
}

export interface CallAgentResult {
  text: string;
  provider: string;
  model: string;
  latencyMs: number;
  tokensPrompt: number;
  tokensCompletion: number;
  agentRunId: string;
}

/**
 * A provider that answers "this model is unavailable for free, use the paid slug" is telling us the
 * free endpoint is gone for good. That is not a retry, and it is not this agent's fault: the route
 * must move at once. Kept as a pure function so the rule is testable.
 */
export function isModelUnavailable(httpStatus: number | undefined, message: string): boolean {
  if (httpStatus === 404 || httpStatus === 410) return true;
  return /unavailable for free|use this slug instead|no endpoints found|model not found|does not exist|not a valid model/i.test(
    message,
  );
}

export function resolveRoute(env: Env, agent: AgentRecord): { provider: string; model: string } {
  if (isMockMode(env)) {
    const vision = agent.input_modalities.includes("image") || agent.input_modalities.includes("video");
    return { provider: "mock", model: vision ? "mock/vision-v1" : "mock/planner-v1" };
  }
  return { provider: agent.provider, model: agent.model_id };
}

/**
 * Live mode: the agent's configured model is used when it is eligible, otherwise the first
 * eligible free model with the required modalities. A run whose configured model is not
 * eligible never silently becomes a paid call: it either falls back within the free pool or
 * fails with quota_exhausted. Hydrogen is additionally checked against the per-run budget.
 */
async function resolveCallRoute(
  env: Env,
  agent: AgentRecord,
  runId: string,
  excludeEndpoints: string[] = [],
  excludeProviders: string[] = [],
): Promise<{ provider: string; model: string; endpointId?: string }> {
  if (isMockMode(env)) return resolveRoute(env, agent);
  // Role chains first: an agent's role names an ordered list of qualified models, and only that
  // list may serve the call. A role with no usable model says so instead of falling through to a
  // model nobody chose for it.
  const roleKey = roleForModalities(agent.input_modalities, agent.role || agent.slug);
  const roleRoute = await loadRoleRoute(env, {
    role: roleKey,
    needs: agent.input_modalities,
    excluded: excludeEndpoints,
    excludeProviders,
  });
  if (roleRoute?.chosen) {
    return {
      provider: roleRoute.chosen.provider_id,
      model: roleRoute.chosen.provider_model_id,
      endpointId: roleRoute.chosen.endpoint_id,
    };
  }
  if (roleRoute && !roleRoute.chosen) {
    throw new ApiError(
      "no_capable_model",
      (roleRoute.reason ?? "No qualified endpoint exists for this role.") +
        " Nothing was sent to a model outside the " + roleKey + " chain.",
      409,
    );
  }
  const endpoint = await chooseEndpointRoute(env, agent, { exclude: excludeEndpoints });
  if (endpoint.route) {
    if (endpoint.route.model === HYDROGEN_MODEL_ID) {
      const complexity = await runComplexity(env, runId);
      await assertHydrogenBudget(env, runId, complexity.complexity, complexity.mode);
    }
    return { provider: endpoint.route.provider, model: endpoint.route.model, endpointId: endpoint.route.endpoint_id };
  }
  // The registry-wide fallback honours the same provider exclusions as the role chains.
  const { choice, selection } = await chooseRoute(env, agent, excludeProviders);
  if (!choice) {
    if (selection.status === "quota_exhausted") {
      throw ApiError.quota("No eligible free provider has quota left for this call. Nothing was sent to a paid model.", {
        rejected: selection.rejected.slice(0, 6),
      });
    }
    throw new ApiError("no_capable_model", "No eligible free model matches the required modalities for " + agent.name + ".", 409);
  }
  if (choice.model === HYDROGEN_MODEL_ID) {
    const complexity = await runComplexity(env, runId);
    await assertHydrogenBudget(env, runId, complexity.complexity, complexity.mode);
  }
  return { provider: choice.provider, model: choice.model };
}

async function runComplexity(env: Env, runId: string): Promise<{ complexity: ReturnType<typeof complexityFromPlan>; mode: RouteMode }> {
  const row = await env.DB.prepare("SELECT mode, plan FROM workflow_runs WHERE id = ?").bind(runId).first<{ mode: string; plan: string | null }>();
  let tasks = 1;
  try {
    const plan = row?.plan ? (JSON.parse(row.plan) as { tasks?: unknown[] }) : null;
    if (plan && Array.isArray(plan.tasks)) tasks = plan.tasks.length;
  } catch {
    tasks = 1;
  }
  const mode = (row?.mode ?? "auto") as RouteMode;
  return { complexity: complexityFromPlan(tasks, mode), mode };
}

/**
 * Runs one provider call under the agent's timeout and aborts the request when it fires. Without the
 * abort the timeout only stopped waiting: the provider request kept running and kept spending the
 * free quota of an answer nobody would read.
 */
export function runWithTimeout<T>(run: (signal: AbortSignal) => Promise<T>, ms: number, label: string): Promise<T> {
  const controller = new AbortController();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      reject(new ApiError("timeout", label + " timed out after " + ms + "ms", 504, true));
    }, ms);
    run(controller.signal).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function backoffMs(attempt: number): number {
  const base = Math.min(4000, 250 * 2 ** attempt);
  return base + Math.floor(Math.random() * 120);
}

/**
 * The single path through which any model is called. Reserves quota first, records the
 * outcome, honours the agent timeout, and retries only retriable failures.
 */
/** The provider's own error code, when the message carries one, e.g. account_rate_limit_exceeded. */
export function providerErrorCode(message: string): string | null {
  const match = /"code"\s*:\s*"([a-z0-9_]{3,60})"/i.exec(message);
  if (match) return match[1];
  const known = /(account_rate_limit_exceeded|rate_limit_exceeded|free_tpm_limit|too_many_concurrent|upstream_capacity_exhausted|tokens_exhausted|insufficient_quota)/i.exec(message);
  return known ? known[1] : null;
}

/**
 * One row per provider attempt, so a failover never overwrites the record of the call that failed.
 * The owner can then see which model really produced an answer, not just which one was configured.
 */
export interface RecordAttemptInput {
  runId: string;
  taskId: string | null;
  agentRunId: string;
  agentId: string;
  attempt: number;
  route: { provider: string; model: string; endpointId?: string };
  status: string;
  httpStatus?: number | null;
  providerErrorCode?: string | null;
  errorClass?: string | null;
  latencyMs?: number;
  /** Normalized usage for this attempt. Null numbers mean the provider did not report them. */
  usage?: NormalizedUsage;
  /** The gateway's own request id when it sent one, so a provider log can be matched to this row. */
  requestId?: string | null;
  retryDecision: string;
  failoverReason: string | null;
  promptSections?: PromptSections;
  /** Script-aware token estimate for the prompt actually sent; used when the provider reports none. */
  promptTokensEstimated?: number;
  /** The provider's whole usage object as JSON, so cache and reasoning fields stay auditable. */
  usageRaw?: string | null;
}

export async function recordAttempt(env: Env, input: RecordAttemptInput): Promise<void> {
  await run(
    env.DB,
    `INSERT INTO provider_attempts (attempt_id, run_id, task_id, agent_run_id, agent_id, attempt_number, provider,
       model_id, endpoint_id, quota_pool, http_status, provider_error_code, tokens_prompt, tokens_completion,
       latency_ms, retry_decision, failover_reason, status, created_at, error_class,
       prompt_chars_system, prompt_chars_sources, prompt_chars_prior_outputs, prompt_chars_task_text,
       prompt_chars_feedback, prompt_chars_brief, prompt_chars_other, prompt_chars_total,
       prompt_tokens_estimated, usage_source, usage_raw, usage_total_tokens, usage_cache_read,
       usage_cache_creation, usage_breakdown, provider_request_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    prefixed("patt"),
    input.runId,
    input.taskId,
    input.agentRunId,
    input.agentId,
    input.attempt,
    input.route.provider,
    input.route.model,
    input.route.endpointId ?? null,
    "pool_" + input.route.provider + "_free",
    input.httpStatus ?? null,
    input.providerErrorCode ?? null,
    input.usage?.prompt ?? 0,
    input.usage?.completion ?? 0,
    input.latencyMs ?? 0,
    input.retryDecision,
    input.failoverReason,
    input.status,
    nowIso(),
    input.errorClass ?? null,
    input.promptSections?.system ?? null,
    input.promptSections?.sources ?? null,
    input.promptSections?.prior_outputs ?? null,
    input.promptSections?.task_text ?? null,
    input.promptSections?.feedback ?? null,
    input.promptSections?.brief ?? null,
    input.promptSections?.other ?? null,
    input.promptSections?.total ?? null,
    input.promptSections ? (input.promptTokensEstimated ?? Math.round(input.promptSections.total / 4)) : null,
    // One place decides the label: provider-reported beats estimated, and neither is claimed for a
    // call that reported nothing.
    input.usage?.source === "provider" ? "provider" : input.usage ? "estimated" : "none",
    input.usageRaw ?? null,
    input.usage?.total ?? null,
    input.usage?.cacheRead ?? null,
    input.usage?.cacheCreation ?? null,
    input.usage?.breakdown ?? null,
    input.requestId ?? null,
  );
}

/**
 * A task that needs an image, a video or audio cannot be served by a text model, so the required
 * modality decides the role before the agent's own title does. This is what stops a visual brief
 * from being routed to a text-only researcher.
 */
/**
 * Phase 5.2: record an attempt without letting a persistence failure undo a successful provider
 * answer. Returns false when the row could not be written, so the caller can keep the answer instead
 * of re-dispatching the same prompt to another provider.
 */
export async function recordAttemptSafely(env: Env, input: RecordAttemptInput): Promise<boolean> {
  try {
    await recordAttempt(env, input);
    return true;
  } catch {
    return false;
  }
}

export function roleForModalities(modalities: string[], agentRole: string): RoleKey {
  if (modalities.includes("video")) return "video";
  if (modalities.includes("audio")) return "audio";
  if (modalities.includes("image")) return "visual";
  return roleForAgentRole(agentRole);
}

export async function callAgent(env: Env, input: CallAgentInput): Promise<CallAgentResult> {
  const { agent } = input;
  const configured = resolveRoute(env, agent);
  if (!configured.model) {
    throw new ApiError("agent_model_missing", "Agent " + agent.name + " has no model configured", 409);
  }
  let route = await resolveCallRoute(env, agent, input.runId);
  await assertModelAllowed(env, route.provider, route.model);

  const agentRunId = prefixed("arun");
  const startedAt = nowIso();
  await run(
    env.DB,
    "INSERT INTO agent_runs (id, run_id, task_id, agent_id, agent_name, model_id, provider, status, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?)",
    agentRunId,
    input.runId,
    input.taskId ?? null,
    agent.id,
    agent.name,
    route.model,
    route.provider,
    startedAt,
  );

  const attempts = Math.max(1, agent.retries + 1);
  // A provider that answers "out of quota" or "rate limited" is not this agent's failure: the
  // call moves to the next eligible free endpoint, up to this many switches, and only then
  // gives up. Before this, one exhausted free account ended the whole task.
  const MAX_ROUTE_SWITCHES = 3;
  const excludedEndpoints: string[] = [];
  // Providers whose account is spent or failing: every model on one draws from the same allowance,
  // so a provider-wide failure leaves the provider instead of walking its other models.
  const excludedProviders = new Set<string>();
  let routeSwitches = 0;
  let lastError: unknown = null;
  // Set when this attempt follows a switch, so its history row names the provider it came from.
  let switchedFrom: string | null = null;
  // Reasoning models can spend a small budget entirely on reasoning and return no content.
  // When that happens the next attempt gets a larger budget instead of repeating the same call.
  let maxTokens = agent.max_output_tokens;
  // One script-aware estimate per call, from the prompt actually sent, so a provider that
  // reports no usage still leaves a comparable number on its attempt row.
  const promptTextSent = input.messages
    .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? null)))
    .join("\n");
  const promptTokensEstimated = estimateTokens(promptTextSent);

  for (let attempt = 0; attempt < attempts; attempt++) {
    const lane = laneFor(agent.slug, agent.role);
    const slot = await acquirePoolSlot(env, { runId: input.runId, agentRunId, lane });
    await logActivity(env, {
      runId: input.runId,
      agentRunId,
      attempt: attempt + 1,
      stage: routeSwitches > 0 ? "backup_selected" : "primary_selected",
      provider: route.provider,
      model: route.model,
      endpointId: route.endpointId ?? null,
      detail: switchedFrom,
    });
    let reserved: Reservation;
    try {
      // Phase 3.5: take one attempt slot before anything else, so every HTTP attempt - failed,
      // retried, switched or delivery - counts against the run's budget.
      await takeAttemptSlot(env, input.runId);
      // Phase 3.3: reserve the prompt estimate plus the output allowance, so a provider's token
      // budget is enforced before the request instead of after the fact.
      reserved = await reserveCall(env, route.provider, route.model, input.runId, {
        tokens: promptTokensEstimated + maxTokens,
      });
    } catch (reserveErr) {
      await releasePoolSlot(env, slot);
      const reserveMessage = reserveErr instanceof Error ? reserveErr.message : String(reserveErr);
      const reserveVerdict = classifyProviderError(undefined, reserveMessage);
      await logActivity(env, {
        runId: input.runId,
        agentRunId,
        attempt: attempt + 1,
        stage: reserveVerdict.errorClass === "B_quota" ? "provider_exhausted" : "primary_failed",
        provider: route.provider,
        model: route.model,
        endpointId: route.endpointId ?? null,
        errorClass: reserveVerdict.errorClass,
        detail: reserveMessage,
      });
      const canSwitch = reserveVerdict.switchProvider && routeSwitches < MAX_ROUTE_SWITCHES;
      if (canSwitch) {
        if (route.endpointId) excludedEndpoints.push(route.endpointId);
        if (reserveVerdict.errorClass === "B_quota") {
          excludedProviders.add(route.provider);
          await blockProvider(env, route.provider, "day", reserveMessage).catch(() => undefined);
        }
        const next = await resolveCallRoute(env, agent, input.runId, excludedEndpoints, [...excludedProviders]);
        const changed = next.endpointId !== route.endpointId || next.provider !== route.provider || next.model !== route.model;
        if (changed) {
          switchedFrom = route.provider + "/" + route.model + " (" + reserveMessage.slice(0, 80) + ")";
          route = next;
          routeSwitches += 1;
          await run(env.DB, "UPDATE agent_runs SET model_id = ?, provider = ? WHERE id = ?", route.model, route.provider, agentRunId);
          attempt -= 1;
          continue;
        }
      }
      throw reserveErr;
    }
    // The adapter belongs to the route of this attempt, not to the route the call started on.
    // Created once before the loop, a failover to another provider kept sending the request to
    // the first provider's endpoint with the new model id: the run badge changed, the network
    // destination did not.
    const adapter = getProvider(env, route.provider);
    try {
      // Phase 3.6: the zero-spend guard runs here, immediately before the HTTP request.
      await assertZeroSpendRoute(env, route);
      const result = await runWithTimeout(
        (signal) =>
          adapter.chat({
            model: route.model,
            messages: input.messages,
            temperature: agent.temperature,
            maxTokens,
            json: input.json,
            agentSlug: agent.slug,
            fixture: input.fixture,
            signal,
          }),
        agent.timeout_ms,
        agent.name,
      );

      // The adapter's own numbers are the fallback when it sent no raw object (the fixture provider
      // does this), so a fixture run still records a comparable shape. A raw object the normalizer
      // cannot read must not overwrite numbers the adapter already mapped.
      const attemptUsage = attemptUsageFrom(result.usage);
      await settleCall(env, reserved.id, {
        status: "success",
        latencyMs: result.latencyMs,
        tokensPrompt: result.usage.prompt,
        tokensCompletion: result.usage.completion,
        retryCount: attempt,
      });
      await env.DB.prepare("UPDATE workflow_runs SET provider_calls = provider_calls + 1 WHERE id = ?").bind(input.runId).run();
      if (route.endpointId) await recordEndpointSuccess(env, route.endpointId);
      await recordAttemptSafely(env, {
        runId: input.runId,
        taskId: input.taskId ?? null,
        agentRunId,
        agentId: agent.id,
        attempt: attempt + 1,
        route,
        status: "success",
        latencyMs: result.latencyMs,
        usage: attemptUsage,
        requestId: result.requestId ?? null,
        retryDecision: "stop",
        failoverReason: switchedFrom ? "switched from " + switchedFrom : null,
        promptSections: input.promptSections,
        promptTokensEstimated,
        usageRaw: result.usage.raw ? JSON.stringify(result.usage.raw).slice(0, 4000) : null,
      });
      await releasePoolSlot(env, slot);
      await logActivity(env, {
        runId: input.runId,
        agentRunId,
        attempt: attempt + 1,
        stage: routeSwitches > 0 ? "backup_completed" : "attempt_succeeded",
        provider: route.provider,
        model: route.model,
        endpointId: route.endpointId ?? null,
        detail: switchedFrom,
      });
      await run(
        env.DB,
        "UPDATE agent_runs SET status = 'completed', output = ?, tokens_prompt = ?, tokens_completion = ?, latency_ms = ?, finished_at = ? WHERE id = ?",
        result.text,
        result.usage.prompt,
        result.usage.completion,
        result.latencyMs,
        nowIso(),
        agentRunId,
      );

      return {
        text: result.text,
        provider: result.provider,
        model: route.model,
        latencyMs: result.latencyMs,
        tokensPrompt: result.usage.prompt,
        tokensCompletion: result.usage.completion,
        agentRunId,
      };
    } catch (err) {
      lastError = err;
      const status = err instanceof ApiError && err.code === "quota_exhausted" ? "quota_error" : "failed";
      await settleCall(env, reserved.id, { status, latencyMs: 0, retryCount: attempt });
      await releasePoolSlot(env, slot);
      const httpish = err instanceof ProviderError ? err.status : (err as { status?: number }).status;
      const rawMessage = err instanceof Error ? err.message : String(err);
      const verdict = classifyProviderError(typeof httpish === "number" ? httpish : undefined, rawMessage);
    // The routing outcome is a different question from the error class: it says whether this is a
    // model failure or a provider-account failure, and only the second one skips the whole provider.
    const routeVerdict = classifyRouteFailure({
      status: typeof httpish === "number" ? httpish : undefined,
      message: rawMessage,
      errorClass: verdict.errorClass,
    });
      // 5xx and timeouts count toward the circuit breaker; a quota or rate-limit answer does not,
      // because that endpoint is healthy and simply out of allowance.
      const transient = verdict.countsTowardCircuit;
      if (route.endpointId && transient) {
        await recordEndpointFailure(env, route.endpointId, err instanceof Error ? err.message : String(err));
      }
      const retriable = verdict.retriable || (err instanceof ProviderError ? err.retriable : false);
      const errMessage = rawMessage;
      // A retired free model fails in well under a second. It must not consume an attempt, and the
      // endpoint must leave routing so the next call does not land on it again.
      const modelGone = verdict.markUnavailable || isModelUnavailable(typeof httpish === "number" ? httpish : undefined, errMessage);
      await logActivity(env, {
        runId: input.runId,
        agentRunId,
        attempt: attempt + 1,
        stage: verdict.errorClass === "B_quota" ? "provider_exhausted" : "primary_failed",
        provider: route.provider,
        model: route.model,
        endpointId: route.endpointId ?? null,
        errorClass: verdict.errorClass,
        detail: describeOutcome(routeVerdict.outcome) + ": " + errMessage.slice(0, 160),
      });
      if (route.endpointId && modelGone) {
        await markEndpointUnavailable(env, route.endpointId, errMessage);
      }
      await recordAttempt(env, {
        runId: input.runId,
        taskId: input.taskId ?? null,
        agentRunId,
        agentId: agent.id,
        attempt: attempt + 1,
        route,
        status,
        httpStatus: typeof httpish === "number" ? httpish : null,
        providerErrorCode: providerErrorCode(errMessage),
        errorClass: verdict.errorClass,
        latencyMs: 0,
        retryDecision: retriable ? "retry" : "stop",
        failoverReason:
          describeOutcome(routeVerdict.outcome) +
          (switchedFrom ? "; switched from " + switchedFrom : "") +
          "; " + errMessage.slice(0, 160),
        promptSections: input.promptSections,
        promptTokensEstimated,
      });
      const reasonOnly = isReasoningWithoutContent(errMessage);
      // Reasoning models can spend a whole budget on reasoning and still answer nothing, so the
      // retry starts from a floor that leaves room for the answer itself.
      if (reasonOnly) maxTokens = Math.min(8000, Math.max(maxTokens * 2, 4000));

      // Quota and rate-limit failures are provider-scoped, so the same call is retried on a
      // different free endpoint instead of burning this provider's remaining attempts.
      const limitHit =
        verdict.switchProvider ||
        verdict.errorClass === "B_quota" ||
        verdict.errorClass === "C_rate_limit" ||
        (err instanceof ApiError && err.code === "quota_exhausted");
      // A provider-wide outcome takes the whole provider out of this call's routing, so a shared
      // account quota is never walked model by model.
      if (routeVerdict.providerWide) excludedProviders.add(route.provider);
      // A hard quota answer is remembered for the day so no later call retries a spent account. A
      // temporary rate limit is not: it only steers this call to another provider.
      if (verdict.errorClass === "B_quota") {
        await blockProvider(env, route.provider, "day", errMessage).catch(() => undefined);
      }
      if ((limitHit || modelGone || routeVerdict.providerWide) && routeSwitches < MAX_ROUTE_SWITCHES) {
        if (route.endpointId) excludedEndpoints.push(route.endpointId);
        const next = await resolveCallRoute(env, agent, input.runId, excludedEndpoints, [...excludedProviders]);
        const changed = next.endpointId !== route.endpointId || next.provider !== route.provider || next.model !== route.model;
        if (changed) {
          switchedFrom = route.provider + "/" + route.model + " (" + errMessage.slice(0, 80) + ")";
          route = next;
          routeSwitches += 1;
          await run(
            env.DB,
            "UPDATE agent_runs SET model_id = ?, provider = ? WHERE id = ?",
            route.model,
            route.provider,
            agentRunId,
          );
          attempt -= 1; // a route switch is not a model failure
          continue;
        }
      }

      if (!retriable || attempt === attempts - 1) break;
      await new Promise((resolve) => setTimeout(resolve, backoffMs(attempt)));
    }
  }

  const message = lastError instanceof Error ? lastError.message : String(lastError);
  await run(
    env.DB,
    "UPDATE agent_runs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?",
    message.slice(0, 500),
    nowIso(),
    agentRunId,
  );
  if (isModelUnavailable(undefined, message)) {
    // No usable endpoint was left for this role: report it as permanent so the task does not
    // re-enter the ready queue and repeat the same refusal.
    throw new ApiError("model_unavailable", message, 503, false);
  }
  throw lastError instanceof Error ? lastError : new ApiError("agent_failed", message, 502, true);
}
