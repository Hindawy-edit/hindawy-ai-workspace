-- 0037: recover the numbers on Gemini attempts that were recorded as zero.
--
-- The normalizer only read OpenAI-shaped usage keys, so a Gemini answer, whose usage object uses
-- promptTokenCount / candidatesTokenCount, was written as tokens_prompt 0, tokens_completion 0 and
-- usage_source 'estimated' even though the provider's real counts were sitting in usage_raw on the
-- same row. The normalizer and the attempt-usage builder are fixed in code; this repairs the rows
-- already written, from the provider's own numbers, and changes nothing else.
UPDATE provider_attempts
   SET tokens_prompt = CAST(json_extract(usage_raw, '$.promptTokenCount') AS INTEGER),
       tokens_completion = CAST(json_extract(usage_raw, '$.candidatesTokenCount') AS INTEGER),
       usage_total_tokens = COALESCE(CAST(json_extract(usage_raw, '$.totalTokenCount') AS INTEGER), usage_total_tokens),
       usage_breakdown = 'complete',
       usage_source = 'provider'
 WHERE provider = 'gemini'
   AND tokens_prompt = 0
   AND tokens_completion = 0
   AND json_extract(usage_raw, '$.promptTokenCount') IS NOT NULL
   AND json_extract(usage_raw, '$.candidatesTokenCount') IS NOT NULL;
