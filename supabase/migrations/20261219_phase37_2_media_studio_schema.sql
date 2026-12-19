-- =============================================================================
-- Phase 37.2 — schema media, matching Supabase Cloud production
-- =============================================================================
-- Service-role only. Does not ALTER public, fnb, holding, prop, or agri.
-- CREATE TABLE IF NOT EXISTS leaves a database that already matches this
-- contract untouched. Seeds use ON CONFLICT DO NOTHING so episode
-- 001-SkyBrightDark and its captions_json are not overwritten.
-- =============================================================================

CREATE SCHEMA IF NOT EXISTS media;

COMMENT ON SCHEMA media IS
  'Phase 37 Multi-Brand Media Studio. Service-role only. Isolated from public and fnb.';

REVOKE ALL ON SCHEMA media FROM PUBLIC;
GRANT USAGE ON SCHEMA media TO service_role;

CREATE OR REPLACE FUNCTION media.touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- brand_kits  PK: brand_code
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS media.brand_kits (
  brand_code text PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  display_name text NOT NULL,
  legal_entity_code text,
  target_duration_min_sec numeric(8, 2),
  target_duration_max_sec numeric(8, 2),
  default_scene_count integer,
  default_veo_scene_count integer,
  default_audio_mode text NOT NULL DEFAULT 'VOICEOVER',
  calibrated_chars_per_sec numeric(8, 2),
  default_atempo numeric(6, 2) NOT NULL DEFAULT 1.00,
  default_bgm_volume numeric(6, 3),
  default_bgm_storage_path text,
  default_bgm_local_name text,
  logo_storage_path text,
  highlight_hex text,
  outline_hex text,
  banner_bg_hex text,
  banner_border_hex text,
  banner_text_hex text,
  font_name text,
  font_size integer,
  outro_badge_default text,
  visual_style_prompt text,
  character_tokens_prompt text,
  negative_prompt text,
  script_formula_prompt text,
  local_workspace_subdir text,
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brand_kits_brand_code_check CHECK (
    brand_code IN ('OWEN108', 'SUPTHAVEE', 'LUCKY_CUP', 'CHATORN')
  ),
  CONSTRAINT brand_kits_audio_mode_check CHECK (
    default_audio_mode IN ('VOICEOVER', 'BGM_ONLY')
  )
);

DROP TRIGGER IF EXISTS trg_media_brand_kits_touch ON media.brand_kits;
CREATE TRIGGER trg_media_brand_kits_touch
  BEFORE UPDATE ON media.brand_kits
  FOR EACH ROW EXECUTE FUNCTION media.touch_updated_at();

-- -----------------------------------------------------------------------------
-- master_assets
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS media.master_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_code text NOT NULL REFERENCES media.brand_kits (brand_code),
  asset_code text NOT NULL UNIQUE,
  asset_type text NOT NULL,
  title text,
  description text,
  prompt_token_snippet text,
  storage_path text,
  local_filename text,
  erp_source_schema text,
  erp_source_table text,
  erp_source_id text,
  is_default_for_brand boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT master_assets_type_check CHECK (
    asset_type IN (
      'CHARACTER_SHEET', 'PRODUCT_REF', 'MENU_REF', 'STOREFRONT_REF', 'BGM_TRACK', 'LOGO_OVERLAY'
    )
  ),
  CONSTRAINT master_assets_erp_schema_check CHECK (
    erp_source_schema IS NULL OR erp_source_schema IN ('public', 'fnb')
  )
);

DROP TRIGGER IF EXISTS trg_media_master_assets_touch ON media.master_assets;
CREATE TRIGGER trg_media_master_assets_touch
  BEFORE UPDATE ON media.master_assets
  FOR EACH ROW EXECUTE FUNCTION media.touch_updated_at();

-- -----------------------------------------------------------------------------
-- episodes
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS media.episodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_code text NOT NULL REFERENCES media.brand_kits (brand_code),
  branch_code text,
  episode_code text NOT NULL UNIQUE,
  topic_prompt text,
  title text NOT NULL,
  hook_title text,
  hook_duration_sec numeric(8, 2),
  outro_badge_text text,
  audio_mode text NOT NULL DEFAULT 'VOICEOVER',
  status text NOT NULL DEFAULT 'DRAFT_SCRIPT',
  target_duration_sec numeric(8, 2),
  estimated_spoken_chars integer,
  master_voiceover_storage_path text,
  master_voiceover_local_name text,
  voiceover_duration_sec numeric(8, 2),
  bgm_override_storage_path text,
  bgm_volume numeric(6, 3),
  atempo numeric(6, 2) NOT NULL DEFAULT 1.00,
  trim_silence boolean NOT NULL DEFAULT true,
  trim_internal_silence boolean NOT NULL DEFAULT true,
  output_video_storage_path text,
  output_video_local_path text,
  output_duration_sec numeric(8, 2),
  social_caption_draft text,
  social_hashtags text[],
  config_snapshot_json jsonb,
  created_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT episodes_audio_mode_check CHECK (audio_mode IN ('VOICEOVER', 'BGM_ONLY')),
  CONSTRAINT episodes_status_check CHECK (
    status IN (
      'DRAFT_SCRIPT', 'VOICE_RECORDED', 'ASSETS_READY', 'QUEUED_RENDER', 'RENDERING',
      'PREVIEW_READY', 'APPROVED', 'PUBLISHED', 'ARCHIVED'
    )
  )
);

DROP TRIGGER IF EXISTS trg_media_episodes_touch ON media.episodes;
CREATE TRIGGER trg_media_episodes_touch
  BEFORE UPDATE ON media.episodes
  FOR EACH ROW EXECUTE FUNCTION media.touch_updated_at();

CREATE INDEX IF NOT EXISTS episodes_brand_updated_idx
  ON media.episodes (brand_code, updated_at DESC);

-- -----------------------------------------------------------------------------
-- episode_scenes  captions_json is a JSON array of caption cards
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS media.episode_scenes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  episode_id uuid NOT NULL REFERENCES media.episodes (id) ON DELETE CASCADE,
  scene_no integer NOT NULL,
  visual_kind text NOT NULL,
  motion_preset text,
  fit_mode text NOT NULL DEFAULT 'cover',
  short_clip_strategy text NOT NULL DEFAULT 'freeze_tail',
  keep_clip_audio boolean NOT NULL DEFAULT false,
  clip_audio_volume numeric(6, 3) NOT NULL DEFAULT 0,
  duration_lock_sec numeric(8, 2),
  weight numeric(8, 2) NOT NULL DEFAULT 1,
  captions_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  script_notes text,
  image_prompt_en text,
  veo_motion_prompt_en text,
  master_asset_id uuid REFERENCES media.master_assets (id) ON DELETE SET NULL,
  visual_storage_path text,
  visual_local_filename text,
  visual_mime_type text,
  aligned_start_sec numeric(8, 2),
  aligned_end_sec numeric(8, 2),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT episode_scenes_episode_no_key UNIQUE (episode_id, scene_no),
  CONSTRAINT episode_scenes_no_check CHECK (scene_no > 0),
  CONSTRAINT episode_scenes_visual_kind_check CHECK (
    visual_kind IN ('IMAGE', 'VEO_VIDEO', 'REAL_FOOTAGE')
  ),
  CONSTRAINT episode_scenes_motion_check CHECK (
    motion_preset IS NULL OR motion_preset IN ('zoom_in', 'zoom_out', 'pan_up', 'pan_down', 'static')
  ),
  CONSTRAINT episode_scenes_fit_check CHECK (fit_mode IN ('cover', 'contain')),
  CONSTRAINT episode_scenes_strategy_check CHECK (
    short_clip_strategy IN ('freeze_tail', 'slow_stretch')
  )
);

DROP TRIGGER IF EXISTS trg_media_episode_scenes_touch ON media.episode_scenes;
CREATE TRIGGER trg_media_episode_scenes_touch
  BEFORE UPDATE ON media.episode_scenes
  FOR EACH ROW EXECUTE FUNCTION media.touch_updated_at();

-- -----------------------------------------------------------------------------
-- render_jobs
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS media.render_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_no text NOT NULL UNIQUE,
  episode_id uuid NOT NULL REFERENCES media.episodes (id) ON DELETE CASCADE,
  brand_code text NOT NULL REFERENCES media.brand_kits (brand_code),
  job_status text NOT NULL DEFAULT 'QUEUED',
  worker_host text,
  use_whisper boolean NOT NULL DEFAULT true,
  config_payload_json jsonb,
  scene_timing_log_json jsonb,
  output_storage_path text,
  output_local_path text,
  output_duration_sec numeric(8, 2),
  error_message text,
  queued_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  CONSTRAINT render_jobs_status_check CHECK (
    job_status IN ('QUEUED', 'CLAIMED', 'RENDERING', 'COMPLETED', 'FAILED', 'CANCELLED')
  )
);

CREATE INDEX IF NOT EXISTS render_jobs_episode_queued_idx
  ON media.render_jobs (episode_id, queued_at DESC);

-- -----------------------------------------------------------------------------
-- social_posts
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS media.social_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  episode_id uuid NOT NULL REFERENCES media.episodes (id) ON DELETE CASCADE,
  brand_code text NOT NULL REFERENCES media.brand_kits (brand_code),
  platform text NOT NULL,
  publish_mode text NOT NULL,
  post_status text NOT NULL DEFAULT 'DRAFT',
  caption_text text,
  scheduled_at timestamptz,
  published_at timestamptz,
  external_post_id text,
  external_post_url text,
  api_cost_usd_est numeric(12, 4),
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT social_posts_episode_platform_key UNIQUE (episode_id, platform),
  CONSTRAINT social_posts_platform_check CHECK (
    platform IN ('YOUTUBE_SHORTS', 'FACEBOOK_REELS', 'TIKTOK', 'X_VIDEO')
  ),
  CONSTRAINT social_posts_mode_check CHECK (
    publish_mode IN ('MANUAL_APPROVAL', 'SCHEDULED', 'DRAFT_INBOX')
  ),
  CONSTRAINT social_posts_status_check CHECK (
    post_status IN (
      'DRAFT', 'READY_TO_POST', 'PUBLISHING', 'PUBLISHED_PUBLIC', 'SENT_TO_DRAFT_INBOX', 'FAILED'
    )
  )
);

DROP TRIGGER IF EXISTS trg_media_social_posts_touch ON media.social_posts;
CREATE TRIGGER trg_media_social_posts_touch
  BEFORE UPDATE ON media.social_posts
  FOR EACH ROW EXECUTE FUNCTION media.touch_updated_at();

-- -----------------------------------------------------------------------------
-- RLS: service_role only
-- -----------------------------------------------------------------------------
ALTER TABLE media.brand_kits ENABLE ROW LEVEL SECURITY;
ALTER TABLE media.master_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE media.episodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE media.episode_scenes ENABLE ROW LEVEL SECURITY;
ALTER TABLE media.render_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE media.social_posts ENABLE ROW LEVEL SECURITY;

ALTER TABLE media.brand_kits FORCE ROW LEVEL SECURITY;
ALTER TABLE media.master_assets FORCE ROW LEVEL SECURITY;
ALTER TABLE media.episodes FORCE ROW LEVEL SECURITY;
ALTER TABLE media.episode_scenes FORCE ROW LEVEL SECURITY;
ALTER TABLE media.render_jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE media.social_posts FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS brand_kits_service_role_all ON media.brand_kits;
CREATE POLICY brand_kits_service_role_all
  ON media.brand_kits FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS master_assets_service_role_all ON media.master_assets;
CREATE POLICY master_assets_service_role_all
  ON media.master_assets FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS episodes_service_role_all ON media.episodes;
CREATE POLICY episodes_service_role_all
  ON media.episodes FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS episode_scenes_service_role_all ON media.episode_scenes;
CREATE POLICY episode_scenes_service_role_all
  ON media.episode_scenes FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS render_jobs_service_role_all ON media.render_jobs;
CREATE POLICY render_jobs_service_role_all
  ON media.render_jobs FOR ALL TO service_role
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS social_posts_service_role_all ON media.social_posts;
CREATE POLICY social_posts_service_role_all
  ON media.social_posts FOR ALL TO service_role
  USING (true) WITH CHECK (true);

GRANT ALL ON ALL TABLES IN SCHEMA media TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA media TO service_role;
REVOKE ALL ON ALL TABLES IN SCHEMA media FROM anon, authenticated;

-- -----------------------------------------------------------------------------
-- Private bucket media_studio, 100 MB
-- -----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'media_studio',
  'media_studio',
  false,
  104857600,
  ARRAY[
    'image/jpeg', 'image/png', 'image/webp',
    'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/wav', 'audio/x-wav', 'audio/wave',
    'video/mp4', 'video/quicktime', 'video/webm',
    'text/plain', 'font/ttf', 'font/otf'
  ]::text[]
)
ON CONFLICT (id) DO UPDATE
SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS media_studio_service_role_insert ON storage.objects;
DROP POLICY IF EXISTS media_studio_service_role_select ON storage.objects;
DROP POLICY IF EXISTS media_studio_service_role_update ON storage.objects;
DROP POLICY IF EXISTS media_studio_service_role_delete ON storage.objects;

CREATE POLICY media_studio_service_role_insert
  ON storage.objects FOR INSERT TO service_role
  WITH CHECK (bucket_id = 'media_studio');

CREATE POLICY media_studio_service_role_select
  ON storage.objects FOR SELECT TO service_role
  USING (bucket_id = 'media_studio');

CREATE POLICY media_studio_service_role_update
  ON storage.objects FOR UPDATE TO service_role
  USING (bucket_id = 'media_studio')
  WITH CHECK (bucket_id = 'media_studio');

CREATE POLICY media_studio_service_role_delete
  ON storage.objects FOR DELETE TO service_role
  USING (bucket_id = 'media_studio');

-- -----------------------------------------------------------------------------
-- Seed brands and, only when missing, episode 001-SkyBrightDark
-- -----------------------------------------------------------------------------
INSERT INTO media.brand_kits (
  brand_code, slug, display_name, target_duration_min_sec, target_duration_max_sec,
  default_scene_count, default_veo_scene_count, default_audio_mode, calibrated_chars_per_sec,
  default_atempo, default_bgm_volume, default_bgm_local_name,
  highlight_hex, outline_hex, banner_bg_hex, banner_border_hex, banner_text_hex,
  font_name, font_size, outro_badge_default, local_workspace_subdir, sort_order
) VALUES
  ('OWEN108', 'owen108', 'Owen108', 60, 65, 7, 2, 'VOICEOVER', 11.68, 1.00, 0.10, 'Under_the_Softened_Sky.mp3', '#E6B655', '#2B1E16', '#1E293B', '#E6B655', '#F8FAFC', 'Leelawadee UI', 58, 'Owen108 · วิทย์รอบตัวกับพี่โอเว่น', 'owen108', 1),
  ('SUPTHAVEE', 'supthavee', 'ทรัพย์ทวี หาดใหญ่', 45, 55, 6, 1, 'VOICEOVER', 12.00, 1.00, 0.12, NULL, '#38BDF8', '#000000', '#1D4ED8', '#BFDBFE', '#F8FAFC', 'Leelawadee UI', 56, 'ทรัพย์ทวี หาดใหญ่', 'supthavee', 2),
  ('LUCKY_CUP', 'lucky_cup', 'Lucky Cup', 20, 30, 5, 1, 'VOICEOVER', 12.00, 1.00, 0.14, NULL, '#FF4D4D', '#000000', '#DC2626', '#FFFFFF', '#FFFFFF', 'Leelawadee UI', 56, 'Lucky Cup', 'lucky_cup', 3),
  ('CHATORN', 'chatorn', 'ชาทรตะโหมด', 25, 35, 6, 1, 'VOICEOVER', 12.00, 1.00, 0.12, NULL, '#FDE047', '#000000', '#6B0F1A', '#FDE047', '#FDE047', 'Leelawadee UI', 56, 'ชาทรตะโหมด', 'chatorn', 4)
ON CONFLICT (brand_code) DO NOTHING;

INSERT INTO media.master_assets (
  brand_code, asset_code, asset_type, title, prompt_token_snippet, storage_path, local_filename, is_default_for_brand
) VALUES
  (
    'OWEN108', 'OWEN_CHARACTER_SHEET', 'CHARACTER_SHEET', 'พี่โอเว่น',
    'Attach the reference file Owen-D.jpeg and keep the subject identical.',
    'owen108/_brand_kit/Owen-D.jpeg', 'Owen-D.jpeg', true
  ),
  (
    'OWEN108', 'OWEN_BGM_SOFTENED_SKY', 'BGM_TRACK', 'Under the Softened Sky',
    NULL, 'owen108/_brand_kit/Under_the_Softened_Sky.mp3', 'Under_the_Softened_Sky.mp3', true
  )
ON CONFLICT (asset_code) DO NOTHING;

INSERT INTO media.episodes (
  brand_code, episode_code, title, hook_title, hook_duration_sec, outro_badge_text,
  audio_mode, status, target_duration_sec, voiceover_duration_sec, master_voiceover_local_name,
  bgm_volume, atempo, trim_silence, trim_internal_silence,
  output_video_storage_path, output_video_local_path, output_duration_sec
) VALUES (
  'OWEN108',
  '001-SkyBrightDark',
  'ทำไมตอนกลางคืนท้องฟ้าไม่เป็นสีฟ้า?',
  E'ทำไมตอนกลางคืน\nท้องฟ้าไม่เป็นสีฟ้า?',
  4.5,
  'Owen108 · วิทย์รอบตัวกับพี่โอเว่น',
  'VOICEOVER',
  'PREVIEW_READY',
  77.46,
  77.46,
  '001-SkyBrightDark.aac',
  0.10,
  1.08,
  true,
  true,
  'owen108/exports/001-SkyBrightDark_owen108_9x16.mp4',
  $local$C:\STV_MEDIA\owen108\exports\001-SkyBrightDark_owen108_9x16.mp4$local$,
  79.27
)
ON CONFLICT (episode_code) DO NOTHING;

INSERT INTO media.episode_scenes (
  episode_id, scene_no, visual_kind, motion_preset, fit_mode, short_clip_strategy,
  keep_clip_audio, clip_audio_volume, weight, captions_json, visual_local_filename,
  aligned_start_sec, aligned_end_sec
)
SELECT e.id, v.scene_no, v.visual_kind, v.motion_preset, 'cover', v.short_clip_strategy,
       false, 0, v.weight, v.captions_json::jsonb, v.visual_local_filename,
       v.aligned_start_sec, v.aligned_end_sec
FROM media.episodes e
JOIN (
  VALUES
    (1, 'VEO_VIDEO', NULL::text, 'slow_stretch', 5.50, '["ลูกเคยถามไหมครับ...","ทำไมตอนกลางคืน [ท้องฟ้าไม่เป็นสีฟ้า]\nเหมือนตอนกลางวัน?"]', 'VDO-Scene 01.mp4', 0.00, 5.60),
    (2, 'IMAGE', 'zoom_in', 'freeze_tail', 8.00, '["ความลับไม่ได้อยู่ที่ท้องฟ้าเปลี่ยนสีครับ","เพราะความจริงแล้ว อากาศบนฟ้า [ไม่มีสี]\nเหมือนกระจกใสๆ ตลอดเวลาเลย!"]', 'Scene-02.jpeg', 5.60, 13.47),
    (3, 'IMAGE', 'zoom_out', 'freeze_tail', 7.50, '["แต่ที่ตอนกลางวันเราเห็นสีฟ้า\nเป็นเพราะแสงแดดที่ดูเหมือนสีขาว","ความจริงข้างในมี [สีรุ้ง]\nซ่อนอยู่ครบทุกสีครับ"]', 'Scene-03.jpeg', 13.47, 21.97),
    (4, 'IMAGE', 'zoom_in', 'freeze_tail', 8.00, '["พอแสงแดดพุ่งชนชั้นบรรยากาศ\nแสง [สีฟ้า] จะกระเด็นกระจายไปทั่วฟ้า","เรียกว่า [การกระเจิงของแสง]\nเราเลยเห็นฟ้าสีฟ้าสดใส"]', 'Scene-04.jpeg', 21.97, 30.70),
    (5, 'VEO_VIDEO', NULL::text, 'slow_stretch', 9.00, '["ทีนี้พอโลกของเราหมุนไปเรื่อยๆ\nจนฝั่งที่เราอยู่หันหลังให้ดวงอาทิตย์","เหมือนเราเอา [ลูกบอลหันหนีไฟฉาย]"]', 'VDO-Scene 05.mp4', 30.70, 38.70),
    (6, 'IMAGE', 'zoom_in', 'freeze_tail', 6.50, '["แสงแดดก็ส่องมาไม่ถึง\nอากาศด้านบนของเราแล้วครับ","พอไม่มีแสงมากระเด็น\nอากาศก็กลับมา [ใสแจ๋ว] เหมือนเดิม"]', 'Scene-06.jpeg', 38.70, 46.80),
    (7, 'IMAGE', 'zoom_out', 'freeze_tail', 8.50, '["สีดำที่เรามองเห็นตอนกลางคืน\nจึงไม่ใช่สีของท้องฟ้า","แต่เรากำลังมองทะลุอากาศออกไปเห็น\n[อวกาศที่มืดมิด] กับดวงดาวไกลๆ ต่างหากครับ"]', 'Scene-07.jpeg', 46.80, 56.87),
    (8, 'IMAGE', 'zoom_in', 'freeze_tail', 7.50, '["สรุปง่ายๆ คือ ท้องฟ้าไม่ได้เปลี่ยนสี","แค่โลกหมุนหลบแสงแดด\nจนเรามองทะลุออกไปเห็นอวกาศครับ"]', 'Scene-08.jpeg', 56.87, 64.30),
    (9, 'IMAGE', 'zoom_in', 'freeze_tail', 9.50, '["คืนนี้ลองเอา [ไฟฉายส่องลูกบอล]\nในห้องมืดดูนะครับ จะเห็นกลางวันกับกลางคืนทันที","แล้วที่บ้านลูกเคยถามเรื่องท้องฟ้าแบบไหนอีก\nคอมเมนต์มาบอก [พี่โอเว่น] ได้เลยนะครับ!"]', 'Scene-09.jpeg', 64.30, 77.46)
) AS v(scene_no, visual_kind, motion_preset, short_clip_strategy, weight, captions_json, visual_local_filename, aligned_start_sec, aligned_end_sec)
  ON true
WHERE e.episode_code = '001-SkyBrightDark'
ON CONFLICT (episode_id, scene_no) DO NOTHING;
