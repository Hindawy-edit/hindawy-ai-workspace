-- Seed data: providers, agents, mock model profiles, and one demo project.

INSERT OR IGNORE INTO users (id, email, display_name, created_at)
VALUES ('usr_owner', 'owner@example.com', 'Workspace owner', '2026-12-01T00:00:00.000Z');

INSERT OR IGNORE INTO workspaces (id, name, owner_email, created_at)
VALUES ('ws_default', 'HINDAWY AI WORKSPACE', 'owner@example.com', '2026-12-01T00:00:00.000Z');

INSERT OR IGNORE INTO providers (id, name, kind, base_url, status, free_tier_note, created_at) VALUES
 ('openrouter', 'OpenRouter', 'openai-compatible', 'https://openrouter.ai/api/v1', 'unconfigured', 'Free :free variants are limited to 20 requests/minute and 50 requests/day per account. No credit purchase needed for :free variants.', '2026-12-01T00:00:00.000Z'),
 ('gemini', 'Google Gemini Developer API', 'google', 'https://generativelanguage.googleapis.com/v1beta', 'unconfigured', 'Free tier quotas are model and project specific. Free-tier prompts may be used to improve Google products.', '2026-12-01T00:00:00.000Z'),
 ('tavily', 'Tavily Search', 'research', 'https://api.tavily.com', 'unconfigured', 'Free plan: 1000 API credits per month. Search and extract consume different credit amounts.', '2026-12-01T00:00:00.000Z'),
 ('mock', 'Deterministic fixture provider', 'mock', '', 'ready', 'Local fixture provider for development, tests and demo screenshots. No network call, no cost. Never used when PROVIDER_MODE=live.', '2026-12-01T00:00:00.000Z');

INSERT OR IGNORE INTO projects (id, workspace_id, name, description, status, is_demo, created_at, updated_at)
VALUES ('prj_demo', 'ws_default', 'Demo - SaaS launch motion direction', 'Demo project created by the seed migration so the workspace is not empty. Records here are labelled demo, not live research.', 'active', 1, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');

INSERT OR IGNORE INTO conversations (id, project_id, title, created_at, updated_at)
VALUES ('cnv_demo', 'prj_demo', 'Launch film direction', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');

INSERT OR IGNORE INTO messages (id, conversation_id, run_id, role, agent_id, content, status, provider_mode, created_at) VALUES
 ('msg_demo_user', 'cnv_demo', NULL, 'user', NULL, 'I need a restrained motion direction for a SaaS launch film: ten scenes, gold accent on near-black, minimal type. Find references and tell me what to copy and what to avoid.', 'complete', NULL, '2026-12-01T00:00:00.000Z'),
 ('msg_demo_assistant', 'cnv_demo', NULL, 'assistant', NULL, 'Demo record. Send a message in this conversation to run the real pipeline: planner, researcher, analysts, independent reviewer, then a synthesised answer with source links.', 'demo', 'seed', '2026-12-01T00:00:01.000Z');
