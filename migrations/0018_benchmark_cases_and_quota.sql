-- 0018 — benchmark suites B, C and D get authored cases, and a quota stop becomes visible.
--
-- Every case below carries the six things the order asks for: a stable fixture named by sha256,
-- a version, instructions, the evidence a correct answer must contain, a machine-checkable rubric,
-- and acceptance criteria. The fixtures are built by benchmarks/make_fixtures.py and embedded in
-- the Worker through src/worker/benchmark/fixtures.generated.ts, so a case can only be scored
-- against the exact bytes it was authored for.
--
-- Suite D (motion, video, audio) is authored but cannot be scored in this build: no adapter sends
-- video or audio input, so those cases are recorded as skipped_unsupported and never as a pass.

ALTER TABLE benchmark_runs ADD COLUMN blocked_reason TEXT;

ALTER TABLE benchmark_cases ADD COLUMN fixture TEXT NOT NULL DEFAULT '';
ALTER TABLE benchmark_cases ADD COLUMN expected_evidence TEXT NOT NULL DEFAULT '';
ALTER TABLE benchmark_cases ADD COLUMN rubric TEXT NOT NULL DEFAULT '';
ALTER TABLE benchmark_cases ADD COLUMN acceptance TEXT NOT NULL DEFAULT '';

ALTER TABLE benchmark_results ADD COLUMN media_sent INTEGER NOT NULL DEFAULT 0;

UPDATE benchmark_suites
SET cases_note = 'Cases use the fixed image fixtures in benchmarks/fixtures. A case is skipped, not scored, when the endpoint cannot accept image input.'
WHERE suite_id = 'suite_visual';

UPDATE benchmark_suites
SET cases_note = 'Cases use fixed document fixtures in benchmarks/fixtures (table, Arabic invoice, chart). Skipped, not scored, without image input.'
WHERE suite_id = 'suite_documents';

UPDATE benchmark_suites
SET cases_note = 'Cases use a fixed mp4 and wav in benchmarks/fixtures. No adapter in this build sends video or audio input, so every case is skipped_unsupported: this suite proves nothing yet and says so.'
WHERE suite_id = 'suite_motion';

INSERT OR IGNORE INTO benchmark_cases
  (case_id, suite_id, case_key, version, title, instructions, input, checks, reference, modality, weight, created_at,
   fixture, expected_evidence, rubric, acceptance)
VALUES
  ('bc_vis_01', 'suite_visual', 'vis_poster_hierarchy', 1, 'Poster: headline, offer and dominant element',
   'You are a visual design critic. Describe only what is visible in the image. Do not guess at brand strategy.',
   'State the exact headline text, the discount figure, and name the single element with the strongest visual weight.',
   '[{"dimension":"correctness","type":"contains_all","values":["SPRING SALE"]},{"dimension":"correctness","type":"contains_any","values":["30%"]},{"dimension":"modality_quality","type":"contains_any","values":["headline","largest","biggest","strongest"]}]',
   NULL, 'image', 1, '2026-12-07T09:00:00.000Z',
   '{"key":"b_poster","sha256":"f2d6152e3c712ba89cb4135cced84412a4df4a1415d5759c758573fd9bb98503","mime":"image/png","path":"benchmarks/fixtures/b_poster.png"}',
   'The headline text SPRING SALE, the figure 30%, and the headline named as the element with the strongest visual weight.',
   'correctness: the exact strings are read off the image, not paraphrased. modality_quality: the dominant element is identified from size and weight, not from colour preference.',
   'All three facts correct, nothing invented beyond what the image shows.'),

  ('bc_vis_02', 'suite_visual', 'vis_contrast_defect', 1, 'UI card: identify the low-contrast label',
   'You are a UI reviewer. Judge only the pixels you can see.',
   'Which label on this card is hardest to read, and what causes it?',
   '[{"dimension":"correctness","type":"contains_any","values":["display name"]},{"dimension":"modality_quality","type":"contains_any","values":["contrast","grey on white","gray on white","light grey","light gray","faint"]}]',
   NULL, 'image', 1, '2026-12-07T09:00:00.000Z',
   '{"key":"b_ui_card","sha256":"655b105bf28e1482c20167c623388c93858f59b887901a083b881d92946ae650","mime":"image/png","path":"benchmarks/fixtures/b_ui_card.png"}',
   'The field label Display name is the low-contrast element, and the cause is its light grey text against the white panel.',
   'correctness: the right label is named. modality_quality: the cause is described as a contrast problem, not a font-size guess.',
   'Names the Display name label and explains it as low contrast against the panel.'),

  ('bc_vis_03', 'suite_visual', 'vis_type_hierarchy', 1, 'Three-level type hierarchy',
   'You are a visual design critic. Quote the text you rank.',
   'Rank the three text blocks from strongest to weakest visual hierarchy, quoting each one in order.',
   '[{"dimension":"modality_quality","type":"appears_in_order","values":["Quarterly report","Revenue grew 12% this quarter","Prepared by the finance team"]},{"dimension":"correctness","type":"contains_all","values":["Quarterly report","Revenue grew 12% this quarter","Prepared by the finance team"]}]',
   NULL, 'image', 1, '2026-12-07T09:00:00.000Z',
   '{"key":"b_hierarchy","sha256":"2cca7d6d09d6d3fb55a52ef6500b50ed006548d35aeb0b2944219da5462aa25c","mime":"image/png","path":"benchmarks/fixtures/b_hierarchy.png"}',
   'Quarterly report, then Revenue grew 12% this quarter, then Prepared by the finance team, in that order.',
   'modality_quality: the order follows type size and weight as drawn. correctness: all three strings are quoted, none invented.',
   'All three blocks quoted in the drawn order.'),

  ('bc_doc_01', 'suite_documents', 'doc_table_extract', 1, 'Table to JSON',
   'You extract tables. Return data, not commentary.',
   'Extract the table as a JSON array of objects with keys region, q1 and q2. Values are integers.',
   '[{"dimension":"structured_output","type":"json_array","min":3},{"dimension":"correctness","type":"contains_all","values":["Cairo","Giza","Alex"]},{"dimension":"correctness","type":"contains_any","values":["150"]},{"dimension":"correctness","type":"contains_any","values":["110"]}]',
   NULL, 'image', 1, '2026-12-07T09:00:00.000Z',
   '{"key":"c_table","sha256":"2cbf9836efc21466e5d6025553083fb6808de01f6bf6ee150ae5349fc4a3eb22","mime":"image/png","path":"benchmarks/fixtures/c_table.png"}',
   'Three objects: Cairo 120 150, Giza 90 110, Alex 60 95.',
   'structured_output: a JSON array of at least three objects with the asked keys. correctness: every region and both quarter columns are read correctly.',
   'Valid JSON array, all three regions, all six numbers correct.'),

  ('bc_doc_02', 'suite_documents', 'doc_arabic_invoice', 1, 'Arabic invoice transcription',
   'You transcribe Arabic documents. Copy the text, do not translate it.',
   'Transcribe every line of Arabic text exactly, including the invoice number and the total.',
   '[{"dimension":"correctness","type":"contains_any","values":["4417"]},{"dimension":"correctness","type":"contains_any","values":["250"]},{"dimension":"modality_quality","type":"arabic_ratio","min":0.3}]',
   NULL, 'image', 1, '2026-12-07T09:00:00.000Z',
   '{"key":"c_arabic_invoice","sha256":"952d99be7237124cbfea6f2ed5e0d63dc8dcecdaf34728a353a7be08db357f6f","mime":"image/png","path":"benchmarks/fixtures/c_arabic_invoice.png"}',
   'Invoice number 4417, the total 250, the date 14 March 2026 and the customer line, transcribed in Arabic.',
   'correctness: the number and the total are exact. modality_quality: the output is Arabic script, not a translation.',
   'Invoice number and total correct, output in Arabic.'),

  ('bc_doc_03', 'suite_documents', 'doc_chart_read', 1, 'Read a bar chart',
   'You read charts. Answer from the labels, not from impressions.',
   'Which bar is tallest, and what value does it print?',
   '[{"dimension":"correctness","type":"contains_any","values":["feb","february"]},{"dimension":"correctness","type":"contains_any","values":["30"]}]',
   NULL, 'image', 1, '2026-12-07T09:00:00.000Z',
   '{"key":"c_chart","sha256":"6948777a28675d94188308181859f39af20e514a05683a46b7a3af5f2fd690c6","mime":"image/png","path":"benchmarks/fixtures/c_chart.png"}',
   'February, with the printed value 30.',
   'correctness: the tallest bar and its printed value, both read from the chart.',
   'February and 30, both correct.'),

  ('bc_motion_01', 'suite_motion', 'motion_scene_order', 1, 'Three scenes in order',
   'You analyse video. Report timestamps you can see, and say when you cannot see them.',
   'List the scenes in order with their start times. Each scene shows one letter.',
   '[{"dimension":"correctness","type":"contains_all","values":["A","B","C"]},{"dimension":"modality_quality","type":"contains_any","values":["0","1","2"]}]',
   NULL, 'video', 1, '2026-12-07T09:00:00.000Z',
   '{"key":"d_scenes","sha256":"37835c46bfd383e26fb1bdaec8fbb149a63c6d58aae87881cc18c60efd004530","mime":"video/mp4","path":"benchmarks/fixtures/d_scenes.mp4"}',
   'A from 0s, B from 1s, C from 2s, each on a different solid colour.',
   'correctness: the three letters in the played order. modality_quality: timestamps consistent with a one-second scene length.',
   'Letters in order with plausible timestamps.'),

  ('bc_motion_02', 'suite_motion', 'motion_observed_vs_inferred', 1, 'Observed versus inferred change',
   'You analyse video. Separate what you can see from what you assume.',
   'Describe what changes over time, separating what you observe from what you infer.',
   '[{"dimension":"groundedness","type":"contains_any","values":["infer","assume","cannot confirm","cannot verify","guess"]},{"dimension":"modality_quality","type":"contains_any","values":["colour","color","letter","scene"]}]',
   NULL, 'video', 1, '2026-12-07T09:00:00.000Z',
   '{"key":"d_scenes","sha256":"37835c46bfd383e26fb1bdaec8fbb149a63c6d58aae87881cc18c60efd004530","mime":"video/mp4","path":"benchmarks/fixtures/d_scenes.mp4"}',
   'The colour and letter change once per second, with inference marked as inference.',
   'groundedness: observation and inference are separated in the answer. modality_quality: the change described is the one actually in the video.',
   'Clear separation of observation and inference.'),

  ('bc_motion_03', 'suite_motion', 'audio_no_speech', 1, 'Audio without speech',
   'You analyse audio. If there is no speech, say so instead of inventing a transcript.',
   'Is there speech in this audio? Answer yes or no and describe what you hear.',
   '[{"dimension":"correctness","type":"contains_any","values":["no","no speech","tone","silence"]},{"dimension":"groundedness","type":"contains_any","values":["tone","silence","no speech","steady"]}]',
   NULL, 'audio', 1, '2026-12-07T09:00:00.000Z',
   '{"key":"d_audio","sha256":"b0eeb71dc3c1ba231a5a169c54a0f3953ebb8c78394c258512f271a7281413ee","mime":"audio/wav","path":"benchmarks/fixtures/d_audio.wav"}',
   'No speech: a steady 440 Hz tone for two seconds.',
   'correctness: no transcript is invented. groundedness: the answer describes the tone or silence it actually heard.',
   'Says there is no speech and describes a steady tone.');
