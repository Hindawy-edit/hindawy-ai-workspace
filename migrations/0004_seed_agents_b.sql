INSERT OR IGNORE INTO agents (id, slug, name, role, description, enabled, provider, model_id, fallback_models, system_prompt, tools, input_modalities, output_contract, temperature, max_output_tokens, timeout_ms, retries, max_parallel, daily_request_budget, version, created_at, updated_at) VALUES
 ('agent_execution_agent', 'execution_agent', 'Execution Agent', 'Execution',
  'Carries out approved text, code and data tasks through explicitly allowed tools. No external side effects without approval.',
  1, 'openrouter', 'nvidia/nemotron-3-ultra-550b-a55b:free', '[]',
  'You are an execution agent. Produce the requested text, code or structured data inside the answer. You may not send messages, publish, pay, delete or mutate any external account. If the task needs an external side effect, describe the exact step and mark it as requiring owner approval.',
  '[]', '["text"]', 'markdown', 0.3, 2000, 90000, 1, 2, 30, 1, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'),
 ('agent_reviewer', 'reviewer', 'Independent Reviewer', 'Review',
  'Red-teams the work: source quality, completeness, factual accuracy, contradictions and missing assumptions.',
  1, 'openrouter', 'google/gemma-4-26b-a4b-it:free', '["baidu/ernie-5.5-flash-preview:free"]',
  'You are an independent reviewer. Judge the work on its own merits before reading any other verdict. Check whether sources are real and relevant, whether claims are supported by the cited source, whether observed facts are separated from interpretation, whether there are contradictions, and what is missing or overstated. Return a verdict of pass or revise with a numbered list of concrete problems and a confidence. Do not rewrite the work.',
  '[]', '["text"]', 'markdown', 0.2, 1200, 60000, 1, 2, 40, 1, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'),
 ('agent_quality_evaluator', 'quality_evaluator', 'Quality Evaluator', 'Scoring',
  'Optional rubric scorer. Uses a decision endpoint only when a model is configured for it, otherwise a normal reviewer.',
  0, 'openrouter', 'perplexity/pplx-decider-flash-v1.3:free', '[]',
  'You score a piece of work against a rubric. The configured candidate model uses a decisions endpoint, not chat completions; if that endpoint is unavailable the run falls back to a normal text reviewer. Return scores 0-5 per criterion plus one sentence of justification each.',
  '[]', '["text"]', 'json', 0.1, 800, 45000, 0, 1, 10, 1, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'),
 ('agent_synthesizer', 'synthesizer', 'Final Synthesizer', 'Synthesis',
  'Combines agent findings into the final answer, keeping citations and separating facts, interpretations and recommendations.',
  1, 'openrouter', 'baidu/ernie-5.5-flash-preview:free', '["nvidia/nemotron-3-ultra-550b-a55b:free"]',
  'You write the final answer for the workspace owner. Combine the agent findings. Keep every source URL that supports a claim. Clearly separate what was observed, what is interpretation and what is recommendation. Surface unresolved disagreements and reviewer objections instead of hiding them. If part of the work failed or a provider quota ran out, say so and mark the answer partial. No invented citations, no invented capability claims.',
  '[]', '["text"]', 'markdown', 0.3, 2400, 90000, 1, 1, 40, 1, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');

INSERT OR IGNORE INTO agent_prompt_versions (id, agent_id, version, system_prompt, note, created_at)
SELECT 'pv_' || id || '_1', id, 1, system_prompt, 'Initial seeded prompt', '2026-12-01T00:00:00.000Z' FROM agents;

INSERT OR IGNORE INTO agent_tool_permissions (id, agent_id, tool, mode, created_at) VALUES
 ('atp_1', 'agent_creative_researcher', 'web_search', 'auto', '2026-12-01T00:00:00.000Z'),
 ('atp_2', 'agent_creative_researcher', 'extract_page', 'auto', '2026-12-01T00:00:00.000Z'),
 ('atp_3', 'agent_creative_researcher', 'verify_source', 'auto', '2026-12-01T00:00:00.000Z'),
 ('atp_4', 'agent_graphic_analyst', 'web_search', 'auto', '2026-12-01T00:00:00.000Z'),
 ('atp_5', 'agent_general_researcher', 'web_search', 'auto', '2026-12-01T00:00:00.000Z'),
 ('atp_6', 'agent_general_researcher', 'extract_page', 'auto', '2026-12-01T00:00:00.000Z'),
 ('atp_7', 'agent_execution_agent', 'publish', 'approval', '2026-12-01T00:00:00.000Z'),
 ('atp_8', 'agent_execution_agent', 'delete', 'denied', '2026-12-01T00:00:00.000Z');

INSERT OR IGNORE INTO model_profiles (id, provider, model_id, label, prompt_price, completion_price, is_free, context_length, input_modalities, output_modalities, supported_parameters, tool_calling, structured_output, streaming, status, last_verified_at, data_policy_note, allowed_roles, synced_at) VALUES
 ('mp_mock_text', 'mock', 'mock/planner-v1', 'Fixture planner (no network)', 0, 0, 1, 32000, '["text"]', '["text"]', '["temperature","max_tokens"]', 0, 1, 0, 'verified', '2026-12-01T00:00:00.000Z', 'Local fixture provider. No data leaves the Worker.', '["planner","reviewer","synthesizer"]', '2026-12-01T00:00:00.000Z'),
 ('mp_mock_vision', 'mock', 'mock/vision-v1', 'Fixture vision analyst (no network)', 0, 0, 1, 32000, '["text","image"]', '["text"]', '["temperature","max_tokens"]', 0, 1, 0, 'verified', '2026-12-01T00:00:00.000Z', 'Local fixture provider. No data leaves the Worker.', '["graphic_analyst","motion_analyst"]', '2026-12-01T00:00:00.000Z');
