#!/usr/bin/env node
/**
 * Vision qualification suite.
 *
 * Sends the same images, with the same prompt, to every candidate vision model, then checks the
 * answer against what is actually printed on each poster. A model passes a per-poster test only when
 * it reads the poster's own words; it passes the cross-poster test only when it names at least three
 * of the four. Nothing here is graded by another model: the check is textual and repeatable.
 *
 * Usage: GEMINI_API_KEY=... node scripts/vision-qualify.mjs [--out docs/vision-qualification.json]
 * Costs: free-tier Gemini calls only (5 requests per model), no paid provider is touched.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

const GEMINI_KEY = process.env.GEMINI_API_KEY;
const OUT = process.argv.includes("--out")
  ? process.argv[process.argv.indexOf("--out") + 1]
  : "docs/vision-qualification.json";

const POSTERS = [
  { file: "/downloads/image-d52ad523.jpg", expect: ["EVERY", "SECOND"], label: "hourglass" },
  { file: "/downloads/image-33d083bb.jpg", expect: ["EVERY", "SCROLL"], label: "phone" },
  { file: "/downloads/image-9d5a51df.jpg", expect: ["ATTENTION", "CURRENCY"], label: "coin" },
  { file: "/downloads/image-214f9ad9.jpg", expect: ["PEOPLE", "BROKE"], label: "statue" },
];

const ALL_MODELS = [
  { id: "gemini-3.5-flash", label: "Gemini 3.5 Flash", provider: "gemini" },
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite", provider: "gemini" },
];

// One model per invocation keeps a single run inside a short timeout; the results are merged after.
const ONLY_MODEL = process.env.ONLY_MODEL ?? "";
const MODELS = ONLY_MODEL ? ALL_MODELS.filter((m) => m.id === ONLY_MODEL) : ALL_MODELS;

const PER_POSTER_PROMPT =
  "أنت ناقد تصميم. حلّل هذا البوستر تحليلاً محدداً: التكوين (أين العناصر ولماذا)، الخطوط وطريقة صف الحروف، لوحة الألوان والتباين، والتسلسل البصري. اذكر النص المكتوب على البوستر حرفياً. لا تكتب وصفاً عاماً.";

const CROSS_POSTER_PROMPT =
  "هذه أربعة بوسترات من سلسلة واحدة. حلّل نظام الهوية البصرية الذي يجمعها: ما الثابت وما المتغير في التكوين والخط واللون والتسلسل، وكيف يبني كل بوستر رسالته داخل النظام. اذكر نص كل بوستر حرفياً.";

function norm(text) {
  return String(text ?? "").toUpperCase().replace(/[^A-Z0-9\u0600-\u06FF ]+/g, " ");
}

function readImage(b64) {
  return { inline_data: { mime_type: "image/jpeg", data: b64 } };
}

async function callGemini(model, parts) {
  const started = Date.now();
  const res = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent?key=" + GEMINI_KEY,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contents: [{ parts }] }),
    },
  );
  const body = await res.json();
  const text = (body.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
  return { status: res.status, latency_ms: Date.now() - started, text, error: body.error?.message ?? null };
}

async function main() {
  if (!GEMINI_KEY) {
    console.error("GEMINI_API_KEY is required");
    process.exitCode = 2;
    return;
  }
  const images = [];
  for (const poster of POSTERS) images.push((await readFile(poster.file)).toString("base64"));
  const onlyPoster = process.env.ONLY_POSTER === undefined ? null : Number(process.env.ONLY_POSTER);
  const onlyCross = process.env.ONLY_CROSS === "1";

  const report = {
    generated_at: new Date().toISOString(),
    prompt_per_poster: PER_POSTER_PROMPT,
    prompt_cross_poster: CROSS_POSTER_PROMPT,
    models: [],
  };

  for (const model of MODELS) {
    const entry = { model: model.id, label: model.label, provider: model.provider, per_poster: [], cross_poster: null, verdict: "fail" };
    for (let i = 0; i < POSTERS.length; i++) {
      if (onlyPoster !== null && onlyPoster !== i) continue;
      if (onlyCross) continue;
      const poster = POSTERS[i];
      const result = await callGemini(model.id, [{ text: PER_POSTER_PROMPT }, readImage(images[i])]);
      const upper = norm(result.text);
      const hits = poster.expect.filter((word) => upper.includes(word));
      const pass = result.status === 200 && hits.length === poster.expect.length && result.text.length > 120;
      entry.per_poster.push({
        poster: poster.label,
        file: poster.file,
        status: result.status,
        latency_ms: result.latency_ms,
        pass,
        matched_text: hits,
        expected_text: poster.expect,
        chars: result.text.length,
        text: result.text,
        error: result.error,
      });
    }
    if (onlyPoster !== null) {
      entry.summary = { per_poster_passed: entry.per_poster.filter((p) => p.pass).length, of: POSTERS.length, cross_poster: null };
      entry.verdict = "partial";
      report.models.push(entry);
      continue;
    }
    const crossParts = [{ text: CROSS_POSTER_PROMPT }, ...images.map((b64) => readImage(b64))];
    const cross = await callGemini(model.id, crossParts);
    const crossUpper = norm(cross.text);
    const crossHits = POSTERS.filter((p) => p.expect.some((w) => crossUpper.includes(w))).map((p) => p.label);
    const crossPass = cross.status === 200 && crossHits.length >= 3 && cross.text.length > 300;
    entry.cross_poster = {
      status: cross.status,
      latency_ms: cross.latency_ms,
      pass: crossPass,
      posters_named: crossHits,
      chars: cross.text.length,
      text: cross.text,
      error: cross.error,
    };
    const perPass = entry.per_poster.filter((p) => p.pass).length;
    entry.verdict = perPass === POSTERS.length && crossPass ? "qualified" : perPass >= 3 ? "conditional" : "fail";
    entry.summary = { per_poster_passed: perPass, of: POSTERS.length, cross_poster: crossPass };
    report.models.push(entry);
  }

  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(report, null, 2));
  for (const model of report.models) {
    console.log(model.model, model.verdict, JSON.stringify(model.summary));
  }
  console.log("written", OUT);
}

main().catch((err) => {
  console.error("vision qualification failed:", err);
  process.exitCode = 1;
});
