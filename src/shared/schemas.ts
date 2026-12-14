import { z } from "zod";
import { EXECUTION_MODES } from "./types";

export const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).optional().default(""),
});

export const patchProjectSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(2000).optional(),
  status: z.enum(["active", "archived"]).optional(),
});

export const createConversationSchema = z.object({
  project_id: z.string().min(1),
  title: z.string().trim().min(1).max(200).optional(),
});

export const attachmentRefSchema = z.object({
  id: z.string().min(1),
});

export const sendMessageSchema = z
  .object({
    conversation_id: z.string().min(1),
    text: z.string().trim().max(20000).optional().default(""),
    mode: z.enum(EXECUTION_MODES).default("auto"),
    agent_ids: z.array(z.string()).max(12).optional().default([]),
    attachments: z.array(attachmentRefSchema).max(8).optional().default([]),
    idempotency_key: z.string().min(8).max(128),
    use_project_context: z.boolean().optional().default(true),
  })
  .refine((value) => value.text.length > 0 || value.attachments.length > 0, {
    message: "A message needs text or at least one attachment",
    path: ["text"],
  });

export const presignSchema = z.object({
  project_id: z.string().min(1),
  filename: z.string().min(1).max(255),
  mime_type: z.string().min(3).max(160),
  // The size at presign time is advisory: some browsers report 0 for a staged file.
  // The real byte count is measured and enforced on PUT /uploads/:id/body, where the
  // bytes actually arrive, so a 0 here must not block the upload with a schema error.
  byte_size: z.number().int().nonnegative().max(64 * 1024 * 1024),
});

export const completeUploadSchema = z.object({
  attachment_id: z.string().min(1),
});

export const agentPatchSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  role: z.string().trim().min(1).max(80).optional(),
  description: z.string().max(600).optional(),
  enabled: z.boolean().optional(),
  provider: z.string().max(40).optional(),
  model_id: z.string().max(160).optional(),
  fallback_models: z.array(z.string()).max(6).optional(),
  system_prompt: z.string().min(20).max(12000).optional(),
  tools: z.array(z.string()).max(20).optional(),
  temperature: z.number().min(0).max(2).optional(),
  max_output_tokens: z.number().int().min(128).max(32000).optional(),
  timeout_ms: z.number().int().min(1000).max(300000).optional(),
  retries: z.number().int().min(0).max(4).optional(),
  max_parallel: z.number().int().min(1).max(8).optional(),
  daily_request_budget: z.number().int().min(0).max(5000).optional(),
});

export const modelTestSchema = z.object({
  model_id: z.string().min(1),
  capabilities: z
    .array(z.enum(["text", "image", "streaming", "tools", "json"]))
    .min(1)
    .default(["text"]),
});

export const modelPolicyPatchSchema = z.object({
  provider: z.string().min(1).max(40),
  model_id: z.string().min(1).max(160),
  enabled: z.boolean().optional(),
  access_class: z.enum(["free_tier", "free_variant", "trial_only", "paid", "unknown"]).optional(),
  commercial_status: z.enum(["allowed", "restricted", "not_for_production", "needs_review", "unknown"]).optional(),
});

export const endpointPatchSchema = z.object({
  enabled: z.boolean().optional(),
  priority: z.number().int().min(0).max(1000).optional(),
  billing_status: z
    .enum(["free_active", "free_trial", "free_quota_exhausted", "paid_locked", "unverified", "deprecated"])
    .optional(),
});

export const settingPatchSchema = z.object({
  key: z.string().min(1).max(80),
  value: z.string().max(400),
});

export const researchSearchSchema = z.object({
  project_id: z.string().min(1),
  query: z.string().trim().min(3).max(300),
  domains: z.array(z.string()).max(6).optional().default([]),
  recency_days: z.number().int().min(0).max(3650).optional().default(0),
  save: z.boolean().optional().default(true),
});

export const createReferenceSchema = z.object({
  project_id: z.string().min(1),
  source_id: z.string().optional(),
  title: z.string().trim().min(1).max(300),
  source_url: z.string().url(),
  designer: z.string().max(160).optional(),
  studio: z.string().max(160).optional(),
  published_at: z.string().max(40).optional(),
  category: z.string().max(80).default("general"),
  style_tags: z.array(z.string()).max(12).optional().default([]),
  medium: z.string().max(60).default("image"),
  discipline: z.string().max(60).default("graphic"),
  preview_image_url: z.string().url().optional(),
  image_attribution: z.string().max(300).optional(),
  summary: z.string().max(2000).default(""),
  observations: z.string().max(4000).default(""),
  interpretation: z.string().max(4000).default(""),
  confidence: z.number().min(0).max(1).default(0.5),
});

export const moodboardSchema = z.object({
  project_id: z.string().min(1),
  name: z.string().trim().min(1).max(120),
  description: z.string().max(600).optional().default(""),
});

export const moodboardItemsSchema = z.object({
  reference_ids: z.array(z.string()).min(1).max(40),
});

// Planner output contract. The planner must return exactly this shape.
export const planTaskSchema = z.object({
  key: z.string().min(1).max(40),
  title: z.string().min(1).max(200),
  description: z.string().min(1).max(2000),
  agent_id: z.string().min(1).max(60),
  depends_on: z.array(z.string().max(40)).max(8).default([]),
  required_tools: z.array(z.string().max(40)).max(8).default([]),
  required_modalities: z.array(z.string().max(24)).max(4).default(["text"]),
  acceptance_criteria: z.array(z.string().max(240)).max(6).default([]),
});

export const runPlanSchema = z.object({
  // The planner writes the intent in its own words, so the cap has to fit a sentence: a
  // 95-character intent used to fail the whole plan and drop every run to the fallback plan.
  intent: z.string().min(1).max(200),
  summary: z.string().min(1).max(1200),
  tasks: z.array(planTaskSchema).min(1).max(8),
  estimated_model_calls: z.number().int().min(1).max(40),
  acceptance_criteria: z.array(z.string().max(240)).max(8).default([]),
  needs_motion_analysis: z.boolean().default(false),
  needs_visual_analysis: z.boolean().default(false),
  notes: z.string().max(600).default(""),
});

export type SendMessageInput = z.infer<typeof sendMessageSchema>;
export type RunPlanInput = z.infer<typeof runPlanSchema>;
