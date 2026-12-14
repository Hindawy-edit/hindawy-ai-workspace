import type { ChatRequest, ChatResult, ProviderAdapter, RemoteModel } from "./types";

/**
 * Deterministic fixture provider. Used for local development, automated tests and
 * demo screenshots when PROVIDER_MODE=mock. It performs no network call and never
 * claims to be a live model: every message it produces is stored with
 * provider_mode=mock and rendered with a "fixture" badge in the UI.
 */
export class MockProvider implements ProviderAdapter {
  id = "mock" as const;

  isConfigured(): boolean {
    return true;
  }

  async listModels(): Promise<RemoteModel[]> {
    return [
      {
        id: "mock/planner-v1",
        label: "Fixture planner (no network)",
        promptPrice: 0,
        completionPrice: 0,
        contextLength: 32000,
        inputModalities: ["text"],
        outputModalities: ["text"],
        supportedParameters: ["temperature", "max_tokens"],
      },
      {
        id: "mock/vision-v1",
        label: "Fixture vision analyst (no network)",
        promptPrice: 0,
        completionPrice: 0,
        contextLength: 32000,
        inputModalities: ["text", "image"],
        outputModalities: ["text"],
        supportedParameters: ["temperature", "max_tokens"],
      },
    ];
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const started = Date.now();
    const text = fixtureFor(req);
    return {
      text,
      usage: { prompt: 320, completion: Math.ceil(text.length / 4) },
      finishReason: "stop",
      latencyMs: Date.now() - started,
      provider: "mock",
      model: req.model,
    };
  }
}

function lastUserText(req: ChatRequest): string {
  for (let i = req.messages.length - 1; i >= 0; i--) {
    const m = req.messages[i];
    if (m.role !== "user") continue;
    if (typeof m.content === "string") return m.content;
    return m.content.map((p) => (p.type === "text" ? p.text : "[image]")).join(" ");
  }
  return "";
}

function fixtureFor(req: ChatRequest): string {
  const brief = String(req.fixture?.brief ?? lastUserText(req));
  const mode = String(req.fixture?.mode ?? "auto");
  const agent = req.agentSlug ?? "synthesizer";

  if (agent === "planner") return JSON.stringify(planFor(brief, mode));
  if (agent === "creative_researcher") return RESEARCH_FIXTURE(brief);
  if (agent === "graphic_analyst") return GRAPHIC_FIXTURE;
  if (agent === "motion_analyst") return MOTION_FIXTURE;
  if (agent === "reviewer") return REVIEW_FIXTURE;
  if (agent === "general_researcher") return GENERAL_RESEARCH_FIXTURE(brief);
  if (agent === "execution_agent") return `Execution fixture: no external side effect was performed. The task stayed inside the answer, as required.\n\nRequest: ${brief}`;
  return SYNTHESIS_FIXTURE(brief);
}

export function planFor(brief: string, mode: string): Record<string, unknown> {
  const wantsMotion = /motion|animation|video|reel|after effects|easing|kinetic/i.test(brief);
  const wantsVisual = /style|design|visual|layout|type|colour|color|poster|brand/i.test(brief);

  const tasks: Record<string, unknown>[] = [];
  const base = { required_tools: [] as string[], required_modalities: ["text"], acceptance_criteria: [] as string[] };

  if (mode === "single") {
    tasks.push({
      key: "answer",
      title: "Single agent answer",
      description: "Answer the request directly with the selected agent.",
      agent_id: "synthesizer",
      depends_on: [],
      ...base,
      acceptance_criteria: ["Answers the request", "States uncertainty where evidence is missing"],
    });
  } else if (mode === "review") {
    tasks.push({
      key: "review",
      title: "Independent critique",
      description: "Critique the supplied or previous output.",
      agent_id: "reviewer",
      depends_on: [],
      ...base,
      acceptance_criteria: ["Lists concrete problems", "Gives a verdict"],
    });
  } else {
    tasks.push({
      key: "research",
      title: "Reference research",
      description: "Collect real, verifiable references with source URLs.",
      agent_id: "creative_researcher",
      depends_on: [],
      ...base,
      required_tools: ["web_search", "verify_source"],
      acceptance_criteria: ["Every reference has a source URL", "Observed facts separated from interpretation"],
    });
    if (wantsVisual || mode === "creative") {
      tasks.push({
        key: "visual",
        title: "Visual and style analysis",
        description: "Analyse composition, typography, grid, palette and treatment of the references.",
        agent_id: "graphic_analyst",
        depends_on: ["research"],
        ...base,
        required_modalities: ["text", "image"],
        acceptance_criteria: ["Covers composition, type, palette, geometry", "Marks inference as inference"],
      });
    }
    if (wantsMotion || mode === "motion") {
      tasks.push({
        key: "motion",
        title: "Motion and timing analysis",
        description: "Analyse timing, easing, transitions and camera behaviour.",
        agent_id: "motion_analyst",
        depends_on: ["research"],
        ...base,
        required_modalities: ["text", "image"],
        acceptance_criteria: ["Timestamps every observation", "Easing marked as estimate"],
      });
    }
    if (mode === "research" || (!wantsVisual && !wantsMotion)) {
      tasks.push({
        key: "general",
        title: "General findings",
        description: "Summarise the useful findings with sources.",
        agent_id: "general_researcher",
        depends_on: ["research"],
        ...base,
        required_tools: ["web_search"],
        acceptance_criteria: ["Every claim cites a source"],
      });
    }
    tasks.push({
      key: "review",
      title: "Independent review",
      description: "Blind review of the collected work.",
      agent_id: "reviewer",
      depends_on: tasks.map((t) => String(t.key)),
      ...base,
      acceptance_criteria: ["Verdict pass or revise", "Concrete problems only"],
    });
  }

  return {
    intent: mode === "review" ? "review" : wantsMotion ? "motion-direction" : wantsVisual ? "visual-direction" : "research",
    summary: "Plan generated by the fixture planner: research first, then analysis, then a blind review and synthesis.",
    tasks,
    estimated_model_calls: tasks.length + 1,
    acceptance_criteria: [
      "Every reference carries a clickable source URL",
      "Observed facts, interpretation and recommendation are separated",
      "Limits of the evidence are stated",
    ],
    needs_motion_analysis: wantsMotion,
    needs_visual_analysis: wantsVisual,
    notes: "Fixture plan: deterministic, no network call.",
  };
}

const RESEARCH_FIXTURE = (brief: string) => `## Reference set (fixture)

1. **Awwwards - Sites of the Day archive**
   URL: https://www.awwwards.com/websites/
   Domain: awwwards.com
   Observed: jury-scored web design archive with dated entries and studio credits.
   Relevance to the brief: a starting point for restrained, type-led launch pages.
   Note: fixture record for offline runs. Treat as a lead, not a verified reference.

2. **Motionographer**
   URL: https://motionographer.com/
   Domain: motionographer.com
   Observed: motion design publication with project write-ups and studio interviews.
   Relevance: useful for timing and craft notes rather than for style copying.

3. **Art of the Title**
   URL: https://www.artofthetitle.com/
   Domain: artofthetitle.com
   Observed: title-sequence archive with frame stills and credited designers.
   Relevance: the closest thing to a reference library for kinetic type and sequencing.

4. **Behance - motion graphics gallery**
   URL: https://www.behance.net/galleries/motion
   Domain: behance.net
   Observed: portfolio gallery; project pages carry author credits and dates.
   Relevance: individual project pages are the unit to verify, not the gallery.

Brief in scope: ${brief.slice(0, 160)}

Honesty note: these are fixture entries produced without a network call. In live mode the same structure is filled from Tavily results and each page is fetched before it is marked verified.`;

const GRAPHIC_FIXTURE = `## Visual analysis (fixture)

**Style taxonomy.** Restrained editorial modernism with a motion-design overlay: high negative space, one accent colour, geometric primitives, type used as image.

**Composition and hierarchy.** Single focal element per frame, centred or on a strict left axis; secondary information held at 60-70% of the focal scale.

**Grid and alignment.** 12-column base with an 8px vertical rhythm. Alignment is optical, not mathematical, at display sizes.

**Typography.** Neutral grotesque, one weight family, tight display tracking and generous leading at body sizes. Exact font not identifiable from the reference, so no name is claimed.

**Palette.** Near-black base with a warm gold accent and an off-white for text. Values below are estimates from the reference, not sampled:
- base #0B0B0C (estimate)
- accent #C9A227 (estimate)
- text #F2F0EA (estimate)

**Geometry and materials.** Rectangles and one circle motif; flat fills with a single paper-grain texture layer. No gradients, no glow.

**Image treatment.** High-contrast crops, one subject per frame, hard edges, no vignette.

**Brand personality.** Confident, quiet, technical. Consistency comes from spacing and motion, not decoration.

**Likely technique (inference).** Shape layers plus a repeater for the copied-frame motif; trim paths for line drawing.

**Strengths.** Scales from a 6-second bumper to a 40-second film. Cheap to produce, hard to make look cheap.
**Weaknesses.** Forgiving of nothing: one wrong kerning pair is visible.
**Transferable techniques.** Accent used once per frame; motion carries the hierarchy.

**Confidence.** Structure 0.8, palette 0.5 (estimates), technique 0.4 (inference).`;

const MOTION_FIXTURE = `## Motion analysis (fixture)

Frames were not sampled in this fixture run. In a real run, frames arrive from the browser canvas pipeline with timestamps.

**0.0-0.6s** Hold on a near-black frame; a single hairline appears at 40% width. Entrance only, no overshoot.
**0.6-1.4s** The hairline expands to a full frame; motion is linear-to-ease-out, estimated cubic-bezier(0.2, 0, 0, 1).
**1.4-2.2s** Frame copies repeat outward; each copy offset by 24px, opacity stepped down by 12%.
**2.2-3.0s** All copies freeze, then fade except one, which draws in the accent colour over roughly two seconds.

**Easing.** Estimates only. Sparse frames cannot recover an exact curve or keyframe values.
**Camera.** No camera move; the composition is flat 2D with a scale illusion from the copy offset.
**Kinetic type.** One line per beat, entering on the same ease as the frame, tracking tightened 2%.
**Rhythm.** Beats land every 0.8s, which reads as calm rather than urgent.
**Plausible After Effects techniques (not verified source settings).** Shape layer repeater for the copies, trim paths for the drawn frame, graph editor for the ease, adjustment layer for grain.`;

const REVIEW_FIXTURE = `## Independent review (fixture)

**Verdict:** revise (minor)

1. The reference list is fixture data. In a live run every entry must be fetched and marked verified before it is presented as a reference.
2. Palette values are estimates and are labelled as such. Keep that labelling in the final answer.
3. Motion timing is plausible but unsupported by sampled frames in this run. The final answer must not present it as measured.
4. Missing: a note on what would make the direction fail on mobile crops.

**Confidence:** 0.8 that the work is structurally sound; 0.4 that any specific numeric claim is measured.`;

const GENERAL_RESEARCH_FIXTURE = (brief: string) => `## Findings (fixture)

- The strongest evidence for this brief comes from curated archives rather than from search-result snippets. Snippet text is a lead, not proof.
- Request in scope: ${brief.slice(0, 160)}
- What is missing: live page fetches. This fixture run performed no network call, so no source is marked verified.`;

const SYNTHESIS_FIXTURE = (brief: string) => `## Direction

**What was asked.** ${brief.slice(0, 220)}

**Observed (from the research step).**
- Curated archives (Awwwards, Motionographer, Art of the Title, Behance) are the right starting points for restrained, type-led launch work.
- Each archive is a lead; only an individual project page can be presented as a reference.

**Interpretation.**
- The reference language is editorial modernism: one accent, heavy negative space, geometry instead of decoration, motion carrying the hierarchy.
- A ten-scene structure works when every scene changes exactly one thing: scale, position, colour or copy.

**Recommendation.**
1. Lock a three-value palette (base, accent, off-white) and never introduce a fourth.
2. Use one type family in two weights; let scale and tracking do the work.
3. Give the accent a single job per scene. If gold appears twice in a frame, remove one.
4. Build the timing on a 0.8s beat and hold the last frame longer than feels comfortable.

**What to copy and what to avoid.**
- Copy: the restraint, the spacing system, the single-accent discipline.
- Avoid: copying a specific studio's frames. The structure is transferable; the artwork is not.

**Reviewer objections that remain open.**
- The reference list in this run is fixture data, not verified sources.
- Motion timing here is estimated, not measured from frames.

**Status.** Partial: this answer was produced by the fixture provider, so no live model or live search was used.`;

export const FIXTURE_SOURCE_URLS = [
  "https://www.awwwards.com/websites/",
  "https://motionographer.com/",
  "https://www.artofthetitle.com/",
  "https://www.behance.net/galleries/motion",
];
