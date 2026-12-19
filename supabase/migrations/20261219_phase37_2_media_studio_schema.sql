-- =============================================================================
-- Phase 37.2A — Schema media (room 6) + private bucket media_studio
-- =============================================================================
-- Draft for Supabase Cloud SQL Editor. Do not apply during store hours.
-- Does not ALTER, DROP, or INSERT into schema public, fnb, holding, prop, or agri.
-- Brand code OWEN108 replaces the retired POWEN_LAB label. The worker still
-- accepts POWEN_LAB as a legacy alias and maps it to OWEN108.
-- Reference cut: 001-SkyBrightDark, MediaWorker rev03, speech 0.00–77.46s,
-- output 79.27s, calibrated_chars_per_sec 11.68.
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
-- brand_kits
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS media.brand_kits (
  id uuid PRIMARY KEY,
  brand_code text NOT NULL,
  slug text NOT NULL,
  display_name text NOT NULL,
  legacy_alias text,
  highlight_hex text NOT NULL,
  banner_bg_hex text NOT NULL,
  banner_border_hex text NOT NULL,
  banner_text_hex text NOT NULL,
  outline_hex text NOT NULL DEFAULT '#000000',
  default_atempo numeric(4, 2) NOT NULL DEFAULT 1.00,
  tail_hold_sec numeric(4, 2) NOT NULL DEFAULT 1.20,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brand_kits_brand_code_key UNIQUE (brand_code),
  CONSTRAINT brand_kits_slug_key UNIQUE (slug),
  CONSTRAINT brand_kits_brand_code_check CHECK (
    brand_code IN ('OWEN108', 'SUPTHAVEE', 'LUCKY_CUP', 'CHATORN')
  ),
  CONSTRAINT brand_kits_hex_check CHECK (
    highlight_hex ~ '^#[0-9A-Fa-f]{6}$'
    AND banner_bg_hex ~ '^#[0-9A-Fa-f]{6}$'
    AND banner_border_hex ~ '^#[0-9A-Fa-f]{6}$'
    AND banner_text_hex ~ '^#[0-9A-Fa-f]{6}$'
    AND outline_hex ~ '^#[0-9A-Fa-f]{6}$'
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
  id uuid PRIMARY KEY,
  brand_kit_id uuid NOT NULL REFERENCES media.brand_kits (id) ON DELETE CASCADE,
  asset_code text NOT NULL,
  asset_role text NOT NULL,
  display_name text NOT NULL,
  file_name text NOT NULL,
  mime_type text NOT NULL,
  storage_path text NOT NULL,
  local_path text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT master_assets_brand_code_key UNIQUE (brand_kit_id, asset_code),
  CONSTRAINT master_assets_role_check CHECK (
    asset_role IN ('CHARACTER_STILL', 'BGM', 'LOGO', 'FONT', 'OTHER')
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
  id uuid PRIMARY KEY,
  brand_kit_id uuid NOT NULL REFERENCES media.brand_kits (id) ON DELETE RESTRICT,
  episode_code text NOT NULL,
  title text NOT NULL,
  hook_title text,
  outro_badge_text text,
  audio_mode text NOT NULL DEFAULT 'VOICEOVER',
  episode_status text NOT NULL DEFAULT 'ALIGNED',
  voice_align_start_sec numeric(8, 2) NOT NULL DEFAULT 0.00,
  voice_align_end_sec numeric(8, 2),
  output_duration_sec numeric(8, 2),
  calibrated_chars_per_sec numeric(6, 2),
  fps integer NOT NULL DEFAULT 30,
  width integer NOT NULL DEFAULT 1080,
  height integer NOT NULL DEFAULT 1920,
  xfade_sec numeric(4, 2) NOT NULL DEFAULT 0.30,
  tail_hold_sec numeric(4, 2) NOT NULL DEFAULT 1.20,
  atempo numeric(4, 2) NOT NULL DEFAULT 1.00,
  pipeline_revision text,
  export_storage_path text,
  export_local_path text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT episodes_brand_code_key UNIQUE (brand_kit_id, episode_code),
  CONSTRAINT episodes_audio_mode_check CHECK (audio_mode IN ('VOICEOVER', 'BGM_ONLY')),
  CONSTRAINT episodes_status_check CHECK (
    episode_status IN ('DRAFT', 'VOICE_READY', 'ALIGNED', 'RENDERED', 'APPROVED', 'PUBLISHED')
  )
);

DROP TRIGGER IF EXISTS trg_media_episodes_touch ON media.episodes;
CREATE TRIGGER trg_media_episodes_touch
  BEFORE UPDATE ON media.episodes
  FOR EACH ROW EXECUTE FUNCTION media.touch_updated_at();

-- -----------------------------------------------------------------------------
-- episode_scenes
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS media.episode_scenes (
  id uuid PRIMARY KEY,
  episode_id uuid NOT NULL REFERENCES media.episodes (id) ON DELETE CASCADE,
  scene_no integer NOT NULL,
  visual_file_name text NOT NULL,
  motion text,
  fit_mode text NOT NULL DEFAULT 'cover',
  short_clip_strategy text NOT NULL DEFAULT 'freeze_tail',
  keep_clip_audio boolean NOT NULL DEFAULT false,
  weight numeric(6, 2),
  captions jsonb NOT NULL DEFAULT '[]'::jsonb,
  align_start_sec numeric(8, 2) NOT NULL,
  align_end_sec numeric(8, 2) NOT NULL,
  duration_sec numeric(8, 2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT episode_scenes_episode_no_key UNIQUE (episode_id, scene_no),
  CONSTRAINT episode_scenes_no_check CHECK (scene_no > 0),
  CONSTRAINT episode_scenes_span_check CHECK (align_end_sec > align_start_sec),
  CONSTRAINT episode_scenes_fit_check CHECK (fit_mode IN ('cover', 'contain')),
  CONSTRAINT episode_scenes_strategy_check CHECK (
    short_clip_strategy IN ('freeze_tail', 'slow_stretch')
  ),
  CONSTRAINT episode_scenes_motion_check CHECK (
    motion IS NULL OR motion IN ('zoom_in', 'zoom_out', 'pan_up', 'pan_down', 'static')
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
  id uuid PRIMARY KEY,
  episode_id uuid NOT NULL REFERENCES media.episodes (id) ON DELETE CASCADE,
  job_status text NOT NULL DEFAULT 'QUEUED',
  pipeline_revision text,
  output_storage_path text,
  output_local_path text,
  output_duration_sec numeric(8, 2),
  error_message text,
  queued_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT render_jobs_status_check CHECK (
    job_status IN ('QUEUED', 'RUNNING', 'PREVIEW_READY', 'APPROVED', 'FAILED', 'CANCELLED')
  )
);

DROP TRIGGER IF EXISTS trg_media_render_jobs_touch ON media.render_jobs;
CREATE TRIGGER trg_media_render_jobs_touch
  BEFORE UPDATE ON media.render_jobs
  FOR EACH ROW EXECUTE FUNCTION media.touch_updated_at();

CREATE INDEX IF NOT EXISTS render_jobs_episode_queued_idx
  ON media.render_jobs (episode_id, queued_at DESC);

-- -----------------------------------------------------------------------------
-- social_posts
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS media.social_posts (
  id uuid PRIMARY KEY,
  episode_id uuid NOT NULL REFERENCES media.episodes (id) ON DELETE CASCADE,
  render_job_id uuid REFERENCES media.render_jobs (id) ON DELETE SET NULL,
  platform text NOT NULL,
  publish_mode text NOT NULL,
  post_status text NOT NULL DEFAULT 'DRAFT',
  caption text,
  external_url text,
  scheduled_at timestamptz,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT social_posts_platform_check CHECK (
    platform IN ('YOUTUBE_SHORTS', 'FACEBOOK_REELS', 'TIKTOK', 'X')
  ),
  CONSTRAINT social_posts_mode_check CHECK (
    publish_mode IN ('PUSH', 'PULL_FROM_URL')
  ),
  CONSTRAINT social_posts_status_check CHECK (
    post_status IN ('DRAFT', 'READY', 'SCHEDULED', 'PUBLISHED', 'FAILED')
  ),
  CONSTRAINT social_posts_tiktok_pull_check CHECK (
    platform <> 'TIKTOK' OR publish_mode = 'PULL_FROM_URL'
  )
);

DROP TRIGGER IF EXISTS trg_media_social_posts_touch ON media.social_posts;
CREATE TRIGGER trg_media_social_posts_touch
  BEFORE UPDATE ON media.social_posts
  FOR EACH ROW EXECUTE FUNCTION media.touch_updated_at();

CREATE INDEX IF NOT EXISTS social_posts_episode_platform_idx
  ON media.social_posts (episode_id, platform);

-- -----------------------------------------------------------------------------
-- RLS: service_role only. No policy for anon or authenticated.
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
-- Private bucket media_studio, 100 MB. ASCII object keys only.
-- -----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'media_studio',
  'media_studio',
  false,
  104857600,
  ARRAY[
    'image/jpeg',
    'image/png',
    'image/webp',
    'audio/mpeg',
    'audio/mp4',
    'audio/aac',
    'audio/wav',
    'audio/x-wav',
    'audio/wave',
    'video/mp4',
    'video/quicktime',
    'video/webm',
    'text/plain',
    'font/ttf',
    'font/otf'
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
-- Seed: 4 brands, Owen108 master assets, episode 001-SkyBrightDark, 9 scenes
-- Scene edges are contiguous and sum to 77.46s. Frame-rounded log lines can
-- differ by 0.01–0.02s; these boundaries are the stored alignment.
-- -----------------------------------------------------------------------------
INSERT INTO media.brand_kits (
  id, brand_code, slug, display_name, legacy_alias,
  highlight_hex, banner_bg_hex, banner_border_hex, banner_text_hex, outline_hex,
  default_atempo, tail_hold_sec
) VALUES
  (
    '37a20000-0000-4000-8000-000000000108',
    'OWEN108', 'owen108', 'Owen108', 'POWEN_LAB',
    '#E6B655', '#1E293B', '#E6B655', '#F8FAFC', '#2B1E16',
    1.00, 1.20
  ),
  (
    '37a20000-0000-4000-8000-000000000520',
    'SUPTHAVEE', 'supthavee', 'ทรัพย์ทวี หาดใหญ่', NULL,
    '#38BDF8', '#1D4ED8', '#BFDBFE', '#F8FAFC', '#000000',
    1.00, 1.00
  ),
  (
    '37a20000-0000-4000-8000-000000000002',
    'LUCKY_CUP', 'lucky_cup', 'Lucky Cup', NULL,
    '#FF4D4D', '#DC2626', '#FFFFFF', '#FFFFFF', '#000000',
    1.00, 1.00
  ),
  (
    '37a20000-0000-4000-8000-000000000003',
    'CHATORN', 'chatorn', 'ชาทรตะโหมด', NULL,
    '#FDE047', '#6B0F1A', '#FDE047', '#FDE047', '#000000',
    1.00, 1.00
  )
ON CONFLICT (brand_code) DO UPDATE
SET
  slug = EXCLUDED.slug,
  display_name = EXCLUDED.display_name,
  legacy_alias = EXCLUDED.legacy_alias,
  highlight_hex = EXCLUDED.highlight_hex,
  banner_bg_hex = EXCLUDED.banner_bg_hex,
  banner_border_hex = EXCLUDED.banner_border_hex,
  banner_text_hex = EXCLUDED.banner_text_hex,
  outline_hex = EXCLUDED.outline_hex,
  default_atempo = EXCLUDED.default_atempo,
  tail_hold_sec = EXCLUDED.tail_hold_sec;

INSERT INTO media.master_assets (
  id, brand_kit_id, asset_code, asset_role, display_name,
  file_name, mime_type, storage_path, local_path
) VALUES
  (
    '37a20000-0000-4000-8000-000000000101',
    '37a20000-0000-4000-8000-000000000108',
    'OWEN_CHARACTER_STILL',
    'CHARACTER_STILL',
    'พี่โอเว่น',
    'Owen-D.jpeg',
    'image/jpeg',
    'owen108/_brand_kit/Owen-D.jpeg',
    $local$C:\STV_MEDIA\owen108\_brand_kit\Owen-D.jpeg$local$
  ),
  (
    '37a20000-0000-4000-8000-000000000102',
    '37a20000-0000-4000-8000-000000000108',
    'OWEN_BGM_SOFTENED_SKY',
    'BGM',
    'Under the Softened Sky',
    'Under_the_Softened_Sky.mp3',
    'audio/mpeg',
    'owen108/_brand_kit/Under_the_Softened_Sky.mp3',
    $local$C:\STV_MEDIA\owen108\_brand_kit\Under_the_Softened_Sky.mp3$local$
  )
ON CONFLICT (brand_kit_id, asset_code) DO UPDATE
SET
  asset_role = EXCLUDED.asset_role,
  display_name = EXCLUDED.display_name,
  file_name = EXCLUDED.file_name,
  mime_type = EXCLUDED.mime_type,
  storage_path = EXCLUDED.storage_path,
  local_path = EXCLUDED.local_path;

INSERT INTO media.episodes (
  id, brand_kit_id, episode_code, title, hook_title, outro_badge_text,
  audio_mode, episode_status,
  voice_align_start_sec, voice_align_end_sec, output_duration_sec, calibrated_chars_per_sec,
  fps, width, height, xfade_sec, tail_hold_sec, atempo,
  pipeline_revision, export_storage_path, export_local_path
) VALUES (
  '37a20000-0000-4000-8000-000000000011',
  '37a20000-0000-4000-8000-000000000108',
  '001-SkyBrightDark',
  'ทำไมตอนกลางคืนท้องฟ้าไม่เป็นสีฟ้า?',
  E'ทำไมตอนกลางคืน\nท้องฟ้าไม่เป็นสีฟ้า?',
  'Owen108 · วิทย์รอบตัวกับพี่โอเว่น',
  'VOICEOVER',
  'RENDERED',
  0.00,
  77.46,
  79.27,
  11.68,
  30,
  1080,
  1920,
  0.30,
  1.81,
  1.08,
  'MediaWorker rev03',
  'owen108/exports/001-SkyBrightDark_owen108_9x16.mp4',
  $local$C:\STV_MEDIA\owen108\exports\001-SkyBrightDark_owen108_9x16.mp4$local$
)
ON CONFLICT (brand_kit_id, episode_code) DO UPDATE
SET
  title = EXCLUDED.title,
  hook_title = EXCLUDED.hook_title,
  outro_badge_text = EXCLUDED.outro_badge_text,
  episode_status = EXCLUDED.episode_status,
  voice_align_start_sec = EXCLUDED.voice_align_start_sec,
  voice_align_end_sec = EXCLUDED.voice_align_end_sec,
  output_duration_sec = EXCLUDED.output_duration_sec,
  calibrated_chars_per_sec = EXCLUDED.calibrated_chars_per_sec,
  pipeline_revision = EXCLUDED.pipeline_revision,
  export_storage_path = EXCLUDED.export_storage_path,
  export_local_path = EXCLUDED.export_local_path,
  tail_hold_sec = EXCLUDED.tail_hold_sec,
  atempo = EXCLUDED.atempo;

INSERT INTO media.episode_scenes (
  id, episode_id, scene_no, visual_file_name, motion, fit_mode,
  short_clip_strategy, keep_clip_audio, weight, captions,
  align_start_sec, align_end_sec, duration_sec
) VALUES
  (
    '37a20000-0000-4000-8000-000000001001',
    '37a20000-0000-4000-8000-000000000011',
    1, 'VDO-Scene 01.mp4', NULL, 'cover', 'slow_stretch', false, 5.50,
    '["ลูกเคยถามไหมครับ...","ทำไมตอนกลางคืน [ท้องฟ้าไม่เป็นสีฟ้า]\nเหมือนตอนกลางวัน?"]'::jsonb,
    0.00, 5.60, 5.60
  ),
  (
    '37a20000-0000-4000-8000-000000001002',
    '37a20000-0000-4000-8000-000000000011',
    2, 'Scene-02.jpeg', 'zoom_in', 'cover', 'freeze_tail', false, 8.00,
    '["ความลับไม่ได้อยู่ที่ท้องฟ้าเปลี่ยนสีครับ","เพราะความจริงแล้ว อากาศบนฟ้า [ไม่มีสี]\nเหมือนกระจกใสๆ ตลอดเวลาเลย!"]'::jsonb,
    5.60, 13.47, 7.87
  ),
  (
    '37a20000-0000-4000-8000-000000001003',
    '37a20000-0000-4000-8000-000000000011',
    3, 'Scene-03.jpeg', 'zoom_out', 'cover', 'freeze_tail', false, 7.50,
    '["แต่ที่ตอนกลางวันเราเห็นสีฟ้า\nเป็นเพราะแสงแดดที่ดูเหมือนสีขาว","ความจริงข้างในมี [สีรุ้ง]\nซ่อนอยู่ครบทุกสีครับ"]'::jsonb,
    13.47, 21.97, 8.50
  ),
  (
    '37a20000-0000-4000-8000-000000001004',
    '37a20000-0000-4000-8000-000000000011',
    4, 'Scene-04.jpeg', 'zoom_in', 'cover', 'freeze_tail', false, 8.00,
    '["พอแสงแดดพุ่งชนชั้นบรรยากาศ\nแสง [สีฟ้า] จะกระเด็นกระจายไปทั่วฟ้า","เรียกว่า [การกระเจิงของแสง]\nเราเลยเห็นฟ้าสีฟ้าสดใส"]'::jsonb,
    21.97, 30.70, 8.73
  ),
  (
    '37a20000-0000-4000-8000-000000001005',
    '37a20000-0000-4000-8000-000000000011',
    5, 'VDO-Scene 05.mp4', NULL, 'cover', 'slow_stretch', false, 9.00,
    '["ทีนี้พอโลกของเราหมุนไปเรื่อยๆ\nจนฝั่งที่เราอยู่หันหลังให้ดวงอาทิตย์","เหมือนเราเอา [ลูกบอลหันหนีไฟฉาย]"]'::jsonb,
    30.70, 38.70, 8.00
  ),
  (
    '37a20000-0000-4000-8000-000000001006',
    '37a20000-0000-4000-8000-000000000011',
    6, 'Scene-06.jpeg', 'zoom_in', 'cover', 'freeze_tail', false, 6.50,
    '["แสงแดดก็ส่องมาไม่ถึง\nอากาศด้านบนของเราแล้วครับ","พอไม่มีแสงมากระเด็น\nอากาศก็กลับมา [ใสแจ๋ว] เหมือนเดิม"]'::jsonb,
    38.70, 46.80, 8.10
  ),
  (
    '37a20000-0000-4000-8000-000000001007',
    '37a20000-0000-4000-8000-000000000011',
    7, 'Scene-07.jpeg', 'zoom_out', 'cover', 'freeze_tail', false, 8.50,
    '["สีดำที่เรามองเห็นตอนกลางคืน\nจึงไม่ใช่สีของท้องฟ้า","แต่เรากำลังมองทะลุอากาศออกไปเห็น\n[อวกาศที่มืดมิด] กับดวงดาวไกลๆ ต่างหากครับ"]'::jsonb,
    46.80, 56.87, 10.07
  ),
  (
    '37a20000-0000-4000-8000-000000001008',
    '37a20000-0000-4000-8000-000000000011',
    8, 'Scene-08.jpeg', 'zoom_in', 'cover', 'freeze_tail', false, 7.50,
    '["สรุปง่ายๆ คือ ท้องฟ้าไม่ได้เปลี่ยนสี","แค่โลกหมุนหลบแสงแดด\nจนเรามองทะลุออกไปเห็นอวกาศครับ"]'::jsonb,
    56.87, 64.30, 7.43
  ),
  (
    '37a20000-0000-4000-8000-000000001009',
    '37a20000-0000-4000-8000-000000000011',
    9, 'Scene-09.jpeg', 'zoom_in', 'cover', 'freeze_tail', false, 9.50,
    '["คืนนี้ลองเอา [ไฟฉายส่องลูกบอล]\nในห้องมืดดูนะครับ จะเห็นกลางวันกับกลางคืนทันที","แล้วที่บ้านลูกเคยถามเรื่องท้องฟ้าแบบไหนอีก\nคอมเมนต์มาบอก [พี่โอเว่น] ได้เลยนะครับ!"]'::jsonb,
    64.30, 77.46, 13.16
  )
ON CONFLICT (episode_id, scene_no) DO UPDATE
SET
  visual_file_name = EXCLUDED.visual_file_name,
  motion = EXCLUDED.motion,
  short_clip_strategy = EXCLUDED.short_clip_strategy,
  weight = EXCLUDED.weight,
  captions = EXCLUDED.captions,
  align_start_sec = EXCLUDED.align_start_sec,
  align_end_sec = EXCLUDED.align_end_sec,
  duration_sec = EXCLUDED.duration_sec;

INSERT INTO media.render_jobs (
  id, episode_id, job_status, pipeline_revision,
  output_storage_path, output_local_path, output_duration_sec,
  started_at, finished_at
) VALUES (
  '37a20000-0000-4000-8000-000000000201',
  '37a20000-0000-4000-8000-000000000011',
  'PREVIEW_READY',
  'MediaWorker rev03',
  'owen108/exports/001-SkyBrightDark_owen108_9x16.mp4',
  $local$C:\STV_MEDIA\owen108\exports\001-SkyBrightDark_owen108_9x16.mp4$local$,
  79.27,
  '2026-12-19 03:07:52+07',
  '2026-12-19 03:11:29+07'
)
ON CONFLICT (id) DO UPDATE
SET
  job_status = EXCLUDED.job_status,
  pipeline_revision = EXCLUDED.pipeline_revision,
  output_duration_sec = EXCLUDED.output_duration_sec,
  output_local_path = EXCLUDED.output_local_path,
  finished_at = EXCLUDED.finished_at;

DO $$
DECLARE
  scene_span numeric;
  scene_count integer;
BEGIN
  SELECT COUNT(*), COALESCE(SUM(duration_sec), 0)
    INTO scene_count, scene_span
  FROM media.episode_scenes
  WHERE episode_id = '37a20000-0000-4000-8000-000000000011';

  IF scene_count <> 9 OR scene_span <> 77.46 THEN
    RAISE EXCEPTION
      '001-SkyBrightDark seed mismatch: scenes=%, span=% (expected 9 scenes, 77.46s)',
      scene_count, scene_span;
  END IF;
END;
$$;
