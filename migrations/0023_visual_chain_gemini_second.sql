-- The visual role needs at least two independent image-capable endpoints, otherwise one account cap
-- (OpenRouter's daily soft cap) is a single point of failure. Gemini 3.5 Flash Lite answered a real
-- image on the free tier (HTTP 200, correct Arabic description), so it goes second on the chain.
-- The FreeModel entries leave the visual chain: they are text-only and can never serve an image call.
UPDATE role_routes
   SET chain = '["cm_super_vl","cm_gemini_flash_lite","cm_nano_omni"]',
       note = 'Image input only. cm_super_vl (OpenRouter) first, then cm_gemini_flash_lite (Gemini free tier) so an OpenRouter cap does not remove vision, then cm_nano_omni. Text-only models are deliberately absent: they cannot serve an image call.',
       updated_at = '2026-12-07T09:46:30.000Z'
 WHERE role_key = 'visual';
