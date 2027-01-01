# สคริปต์ดึงผังฐานข้อมูลครบ 5+1 Schemas (`Supabase_Snippet-SchemaDump.csv`)

ใช้รันบน **Supabase Cloud SQL Editor** แล้วกด **Download CSV** ตั้งชื่อไฟล์เป็น `Supabase_Snippet-SchemaDump.csv` (หรือ `Supabase Snippet-SchemaDump.csv` ในโฟลเดอร์โปรเจกต์ Git) เพื่อซิงก์โครงสร้างครบทั้ง 6 ห้อง (`public`, `holding`, `fnb`, `prop`, `agri`, `media`) และถัง `storage.buckets` (อัปเดตสถานะล่าสุด Phase 35.1 / `rev213` วันที่ 01/01/2570 — 202 ตาราง/วิว, 279 ฟังก์ชัน/RPCs, 123 Triggers, 12 ถัง Storage)

```sql
-- ============================================================================
-- SUPTHAVEE & UNIFIED HOLDING ERP — 5+1 SCHEMA DUMP SNIPPET (v2.2 Multi-Schema)
-- Baseline: Phase 35.1 / rev213 (01/01/2570)
-- Schemas Covered: public, holding, fnb, prop, agri, media + storage.buckets
-- ============================================================================

WITH target_schemas AS (
  SELECT unnest(ARRAY['public', 'holding', 'fnb', 'prop', 'agri', 'media']) AS schema_name
),
fmt_obj AS (
  SELECT
    schema_name,
    CASE WHEN schema_name = 'public' THEN '' ELSE schema_name || '.' END AS prefix
  FROM target_schemas
),
sec_columns AS (
  SELECT
    1 AS sort_sec,
    '1_TABLE_COLUMN'::text AS section,
    (f.prefix || c.table_name)::text AS object_name,
    c.column_name::text AS sub_name,
    CASE
      WHEN c.data_type = 'character varying' AND c.character_maximum_length IS NOT NULL
        THEN 'character varying(' || c.character_maximum_length || ')'
      WHEN c.data_type = 'ARRAY'
        THEN COALESCE(c.udt_name, 'ARRAY')
      WHEN c.data_type = 'USER-DEFINED'
        THEN c.udt_name
      ELSE c.data_type
    END::text AS data_type_or_signature,
    c.is_nullable::text AS is_nullable_or_mode,
    COALESCE(
      CASE
        WHEN c.is_generated = 'ALWAYS'
          THEN 'GENERATED ALWAYS AS (' || COALESCE(c.generation_expression, '') || ') STORED'
        ELSE c.column_default
      END,
      ''
    )::text AS default_or_definition,
    ('ordinal=' || c.ordinal_position)::text AS extra_metadata
  FROM information_schema.columns c
  JOIN fmt_obj f ON f.schema_name = c.table_schema
  JOIN information_schema.tables t
    ON t.table_schema = c.table_schema
   AND t.table_name = c.table_name
   AND t.table_type = 'BASE TABLE'
),
sec_fks AS (
  SELECT
    2 AS sort_sec,
    '2_FOREIGN_KEY'::text AS section,
    (CASE WHEN ns.nspname = 'public' THEN '' ELSE ns.nspname || '.' END || cl.relname)::text AS object_name,
    con.conname::text AS sub_name,
    pg_get_constraintdef(con.oid)::text AS data_type_or_signature,
    'FK'::text AS is_nullable_or_mode,
    (CASE WHEN fns.nspname = 'public' THEN '' ELSE fns.nspname || '.' END || fcl.relname)::text AS default_or_definition,
    ''::text AS extra_metadata
  FROM pg_constraint con
  JOIN pg_class cl ON cl.oid = con.conrelid
  JOIN pg_namespace ns ON ns.oid = cl.relnamespace
  JOIN pg_class fcl ON fcl.oid = con.confrelid
  JOIN pg_namespace fns ON ns.oid = fcl.relnamespace
  WHERE con.contype = 'f'
    AND ns.nspname IN (SELECT schema_name FROM target_schemas)
),
sec_enums AS (
  SELECT
    3 AS sort_sec,
    '3_ENUM_TYPE'::text AS section,
    (CASE WHEN n.nspname = 'public' THEN '' ELSE n.nspname || '.' END || t.typname)::text AS object_name,
    'ENUM_VALUES'::text AS sub_name,
    string_agg(e.enumlabel, ' | ' ORDER BY e.enumsortorder)::text AS data_type_or_signature,
    'ENUM'::text AS is_nullable_or_mode,
    ''::text AS default_or_definition,
    ('count=' || count(*))::text AS extra_metadata
  FROM pg_type t
  JOIN pg_enum e ON t.oid = e.enumtypid
  JOIN pg_namespace n ON n.oid = t.typnamespace
  WHERE n.nspname IN (SELECT schema_name FROM target_schemas)
  GROUP BY n.nspname, t.typname
),
sec_rpcs AS (
  SELECT
    4 AS sort_sec,
    '4_RPC_FUNCTION'::text AS section,
    (CASE WHEN n.nspname = 'public' THEN '' ELSE n.nspname || '.' END || p.proname)::text AS object_name,
    ('oid_' || p.oid)::text AS sub_name,
    ('(' || pg_get_function_identity_arguments(p.oid) || ') -> ' || pg_get_function_result(p.oid))::text AS data_type_or_signature,
    CASE WHEN p.prosecdef THEN 'SECURITY_DEFINER' ELSE 'SECURITY_INVOKER' END::text AS is_nullable_or_mode,
    l.lanname::text AS default_or_definition,
    CASE p.provolatile
      WHEN 'i' THEN 'IMMUTABLE'
      WHEN 's' THEN 'STABLE'
      ELSE 'VOLATILE'
    END::text AS extra_metadata
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  JOIN pg_language l ON l.oid = p.prolang
  WHERE n.nspname IN (SELECT schema_name FROM target_schemas)
    AND p.prokind = 'f'
),
sec_triggers AS (
  SELECT
    5 AS sort_sec,
    '5_TRIGGER'::text AS section,
    (CASE WHEN ns.nspname = 'public' THEN '' ELSE ns.nspname || '.' END || cl.relname)::text AS object_name,
    tg.tgname::text AS sub_name,
    p.proname::text AS data_type_or_signature,
    CASE WHEN tg.tgenabled = 'D' THEN 'DISABLED' ELSE 'ENABLED' END::text AS is_nullable_or_mode,
    pg_get_triggerdef(tg.oid)::text AS default_or_definition,
    ''::text AS extra_metadata
  FROM pg_trigger tg
  JOIN pg_class cl ON cl.oid = tg.tgrelid
  JOIN pg_namespace ns ON ns.oid = cl.relnamespace
  JOIN pg_proc p ON p.oid = tg.tgfoid
  WHERE NOT tg.tgisinternal
    AND ns.nspname IN (SELECT schema_name FROM target_schemas)
),
sec_rls_views AS (
  SELECT
    6 AS sort_sec,
    '6_TABLE_RLS_AND_VIEW'::text AS section,
    (CASE WHEN ns.nspname = 'public' THEN '' ELSE ns.nspname || '.' END || cl.relname)::text AS object_name,
    CASE WHEN cl.relkind = 'v' THEN 'VIEW' ELSE 'BASE_TABLE' END::text AS sub_name,
    CASE
      WHEN cl.relkind = 'v' THEN 'VIEW'
      WHEN cl.relrowsecurity THEN 'RLS_ENABLED'
      ELSE 'RLS_DISABLED'
    END::text AS data_type_or_signature,
    ('policies=' || COALESCE(pol.pol_count, 0))::text AS is_nullable_or_mode,
    ('est_rows=' || GREATEST(cl.reltuples::bigint, 0))::text AS default_or_definition,
    ('schema=' || ns.nspname)::text AS extra_metadata
  FROM pg_class cl
  JOIN pg_namespace ns ON ns.oid = cl.relnamespace
  LEFT JOIN (
    SELECT polrelid, count(*) AS pol_count
    FROM pg_policy
    GROUP BY polrelid
  ) pol ON pol.polrelid = cl.oid
  WHERE ns.nspname IN (SELECT schema_name FROM target_schemas)
    AND cl.relkind IN ('r', 'v')
),
sec_buckets AS (
  SELECT
    7 AS sort_sec,
    '7_STORAGE_BUCKET'::text AS section,
    b.id::text AS object_name,
    b.name::text AS sub_name,
    CASE WHEN b.public THEN 'PUBLIC_BUCKET' ELSE 'PRIVATE_BUCKET' END::text AS data_type_or_signature,
    COALESCE('limit=' || b.file_size_limit::text, 'limit=none')::text AS is_nullable_or_mode,
    COALESCE(array_to_string(b.allowed_mime_types, ', '), 'ANY')::text AS default_or_definition,
    ''::text AS extra_metadata
  FROM storage.buckets b
)
SELECT
  section,
  object_name,
  sub_name,
  data_type_or_signature,
  is_nullable_or_mode,
  default_or_definition,
  extra_metadata
FROM (
  SELECT * FROM sec_columns
  UNION ALL SELECT * FROM sec_fks
  UNION ALL SELECT * FROM sec_enums
  UNION ALL SELECT * FROM sec_rpcs
  UNION ALL SELECT * FROM sec_triggers
  UNION ALL SELECT * FROM sec_rls_views
  UNION ALL SELECT * FROM sec_buckets
) all_objects
ORDER BY sort_sec, object_name, sub_name;
```
