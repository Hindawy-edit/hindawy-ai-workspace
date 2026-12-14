import { describe, expect, it } from "vitest";
import {
  agentPatchSchema,
  createReferenceSchema,
  presignSchema,
  runPlanSchema,
  sendMessageSchema,
} from "../../src/shared/schemas";

describe("sendMessageSchema", () => {
  it("accepts a normal message and defaults the mode", () => {
    const parsed = sendMessageSchema.parse({
      conversation_id: "conv-1",
      text: "  Visual direction for a poster  ",
      idempotency_key: "idem-1234",
    });
    expect(parsed.text).toBe("Visual direction for a poster");
    expect(parsed.mode).toBe("auto");
    expect(parsed.attachments).toEqual([]);
  });

  it("rejects an empty message", () => {
    const result = sendMessageSchema.safeParse({ conversation_id: "c", text: "   ", idempotency_key: "idem-1234" });
    expect(result.success).toBe(false);
  });

  it("accepts a message that carries only attachments", () => {
    const parsed = sendMessageSchema.parse({
      conversation_id: "c",
      idempotency_key: "idem-1234",
      attachments: [{ id: "att_1" }, { id: "att_2" }],
    });
    expect(parsed.text).toBe("");
    expect(parsed.attachments).toHaveLength(2);
  });

  it("rejects a missing idempotency key", () => {
    const result = sendMessageSchema.safeParse({ conversation_id: "c", text: "hi" });
    expect(result.success).toBe(false);
  });

  it("rejects an unknown execution mode", () => {
    const result = sendMessageSchema.safeParse({
      conversation_id: "c",
      text: "hi",
      mode: "turbo",
      idempotency_key: "idem-1234",
    });
    expect(result.success).toBe(false);
  });

  it("rejects more than eight attachments", () => {
    const result = sendMessageSchema.safeParse({
      conversation_id: "c",
      text: "hi",
      idempotency_key: "idem-1234",
      attachments: Array.from({ length: 9 }, (_, i) => ({ id: "a" + i })),
    });
    expect(result.success).toBe(false);
  });
});

describe("presignSchema", () => {
  it("accepts a 2 MB png", () => {
    const result = presignSchema.safeParse({
      project_id: "p1",
      filename: "poster.png",
      mime_type: "image/png",
      byte_size: 2 * 1024 * 1024,
    });
    expect(result.success).toBe(true);
  });

  it("rejects a file above 64 MB", () => {
    const result = presignSchema.safeParse({
      project_id: "p1",
      filename: "huge.png",
      mime_type: "image/png",
      byte_size: 65 * 1024 * 1024,
    });
    expect(result.success).toBe(false);
  });

  it("accepts a zero size because the real byte count is measured on upload", () => {
    const result = presignSchema.safeParse({
      project_id: "p1",
      filename: "a.png",
      mime_type: "image/png",
      byte_size: 0,
    });
    expect(result.success).toBe(true);
  });

  it("rejects a negative size", () => {
    const result = presignSchema.safeParse({
      project_id: "p1",
      filename: "a.png",
      mime_type: "image/png",
      byte_size: -5,
    });
    expect(result.success).toBe(false);
  });
});

describe("agentPatchSchema", () => {
  it("accepts a partial patch", () => {
    expect(agentPatchSchema.safeParse({ enabled: false }).success).toBe(true);
  });

  it("rejects an absurd parallel setting", () => {
    expect(agentPatchSchema.safeParse({ max_parallel: 12 }).success).toBe(false);
  });

  it("rejects a system prompt that is too short to be useful", () => {
    expect(agentPatchSchema.safeParse({ system_prompt: "be good" }).success).toBe(false);
  });

  it("rejects a temperature outside the supported range", () => {
    expect(agentPatchSchema.safeParse({ temperature: 3 }).success).toBe(false);
  });
});

describe("createReferenceSchema", () => {
  it("requires a real source url", () => {
    const base = { project_id: "p1", title: "Poster study" };
    expect(createReferenceSchema.safeParse({ ...base, source_url: "not-a-url" }).success).toBe(false);
    const ok = createReferenceSchema.safeParse({ ...base, source_url: "https://example.com/work" });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.category).toBe("general");
      expect(ok.data.confidence).toBe(0.5);
    }
  });
});

describe("runPlanSchema", () => {
  it("rejects a plan with more than eight tasks", () => {
    const tasks = Array.from({ length: 9 }, (_, i) => ({
      key: "t" + i,
      title: "Task " + i,
      description: "Do the thing",
      agent_id: "synthesizer",
    }));
    const result = runPlanSchema.safeParse({
      intent: "research",
      summary: "Too many tasks",
      tasks,
      estimated_model_calls: 9,
    });
    expect(result.success).toBe(false);
  });

  it("rejects a plan without tasks", () => {
    const result = runPlanSchema.safeParse({ intent: "research", summary: "Empty", tasks: [], estimated_model_calls: 1 });
    expect(result.success).toBe(false);
  });
});

describe("planner schema limits fit real model output", () => {
  it("accepts a sentence-long intent, a long title and a long summary", () => {
    const intent =
      "comprehensive_visual_style_analysis: the user wants a thorough analysis of collage style, its history and technique";
    expect(intent.length).toBeGreaterThan(60);
    const parsed = runPlanSchema.safeParse({
      intent,
      summary: "s".repeat(900),
      tasks: [
        {
          key: "research",
          title: "t".repeat(180),
          description: "d".repeat(1500),
          agent_id: "agent_creative_researcher",
          depends_on: [],
          required_tools: [],
          required_modalities: ["text"],
          acceptance_criteria: ["sources"],
        },
      ],
      estimated_model_calls: 4,
      acceptance_criteria: ["sources cited"],
      needs_motion_analysis: false,
    });
    expect(parsed.success).toBe(true);
  });
});
