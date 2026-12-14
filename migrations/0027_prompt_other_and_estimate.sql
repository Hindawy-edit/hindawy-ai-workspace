-- The 'other' prompt bucket (media lines, rules, separators) was computed but had no column, so it
-- was only visible as the gap between prompt_chars_total and the named sections. Store it.
ALTER TABLE provider_attempts ADD COLUMN prompt_chars_other INTEGER;
