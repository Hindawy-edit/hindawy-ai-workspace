# Research and references

## Pipeline

1. An agent calls a research tool (`web_search`, `image_search`, `find_projects`, `find_studios`,
   `find_motion_examples`, `extract_page`, `verify_source`, `capture_page`).
2. Search results are normalised: lowercased host, tracking parameters removed, fragment dropped,
   query parameters sorted, trailing slash trimmed.
3. `dedupeSources` keeps one row per normalised URL and fills missing titles/snippets from duplicates.
4. In live mode each source is verified with a real HTTP fetch (status, final URL, page title). The
   result is stored as `verified`, `failed` or `unreachable` with the HTTP status and timestamp.
5. In mock mode verification is skipped and the source stays `unverified` with the reason recorded.
   Fixture results say they are fixture results.

## Reference library

A `visual_reference` records the source URL and domain, plus four separate fields so a guess can never
masquerade as an observation:

- `summary` — what the source is.
- `observations` — what is actually visible, described plainly.
- `interpretation` — what it suggests for the brief.
- `confidence` — 0 to 1.

References can be collected into moodboards (`/references`, `/api/moodboards`).

## Why this shape

The owner's risk is a plausible-sounding reference that does not exist. Keeping the URL, the
normalised URL, the verification status and the fetch timestamp means any claim can be re-checked, and
keeping observation and interpretation apart means the difference survives into the final answer.
