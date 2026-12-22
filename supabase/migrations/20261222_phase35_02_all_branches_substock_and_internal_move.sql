-- =============================================================================
-- Phase 35.02 / FnBSystem rev146
-- Evidence copy of the 4-tier storage-zone SQL already applied on Supabase Cloud.
-- FRONT_DISPLAY 10, SUB_STOCK 15, BACKROOM 20, WAREHOUSE 30 on all 5 branches.
-- Trigger trg_sync_storage_location_to_branch_zone keeps branch_storage_zones aligned.
-- Idempotent function/trigger replace. Do not re-run data repairs.
-- Does not ALTER public, holding, media, prop, or agri.
-- =============================================================================
-- fnb.sync_storage_location_to_branch_zone_trg
CREATE OR REPLACE FUNCTION fnb.sync_storage_location_to_branch_zone_trg()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'fnb', 'public'
AS $function$

DECLARE

  v_open_pack BOOLEAN := (NEW.zone_type IN ('FRONT_DISPLAY', 'SUB_STOCK'));

  v_prefer_carton BOOLEAN := (NEW.zone_type IN ('BACKROOM', 'WAREHOUSE'));

  v_classic_code VARCHAR(50) := CASE NEW.zone_type

    WHEN 'FRONT_DISPLAY' THEN 'ZONE_1_BAR_DISPLAY'

    WHEN 'BACKROOM' THEN 'ZONE_2_BACKROOM'

    WHEN 'WAREHOUSE' THEN 'ZONE_3_FLOOR2_WAREHOUSE'

    ELSE NEW.location_code

  END;

BEGIN

  IF NEW.zone_type NOT IN ('FRONT_DISPLAY', 'SUB_STOCK', 'BACKROOM', 'WAREHOUSE') THEN

    RETURN NEW;

  END IF;



  UPDATE fnb.branch_storage_zones

  SET

    mapped_location_code = NEW.location_code,

    allow_open_pack_weight = v_open_pack,

    prefer_carton_input = v_prefer_carton,

    sort_order = COALESCE(NEW.sort_order, sort_order),

    is_active = COALESCE(NEW.is_active, true),

    updated_at = now()

  WHERE branch_code = NEW.branch_code

    AND (

      mapped_location_code = NEW.location_code

      OR zone_code = NEW.location_code

      OR (zone_code = v_classic_code AND (mapped_location_code IS NULL OR mapped_location_code = NEW.location_code))

    );



  IF NOT FOUND THEN

    INSERT INTO fnb.branch_storage_zones (

      branch_code,

      zone_code,

      zone_name_th,

      mapped_location_code,

      allow_open_pack_weight,

      prefer_carton_input,

      sort_order,

      is_active,

      updated_at

    )

    VALUES (

      NEW.branch_code,

      NEW.location_code,

      NEW.location_name_th,

      NEW.location_code,

      v_open_pack,

      v_prefer_carton,

      COALESCE(NEW.sort_order, 15),

      COALESCE(NEW.is_active, true),

      now()

    );

  END IF;



  RETURN NEW;

END;

$function$
;

-- fnb.trg_fill_storage_location_short_label
CREATE OR REPLACE FUNCTION fnb.trg_fill_storage_location_short_label()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$

BEGIN

  IF NEW.short_label IS NULL OR btrim(NEW.short_label) = '' THEN

    NEW.short_label := CASE

      WHEN NEW.zone_type = 'SUB_STOCK' OR NEW.location_name_th ILIKE '%ใต้เคาน์เตอร์%' OR NEW.location_name_th ILIKE '%เคาน์เตอร์%' THEN 'ใต้เคาน์เตอร์'

      WHEN NEW.location_name_th ILIKE '%ชั้น2%' OR NEW.location_name_th ILIKE '%ชั้น 2%' THEN 'ชั้น2'

      WHEN NEW.zone_type = 'FRONT_DISPLAY' OR NEW.location_name_th ILIKE '%หน้าร้าน%' THEN 'ตู้หน้า'

      WHEN NEW.location_name_th ILIKE '%โกดัง%' THEN 'โกดัง'

      WHEN NEW.zone_type = 'BACKROOM' OR NEW.location_name_th ILIKE '%หลังร้าน%' THEN 'ด้านหลัง'

      ELSE left(COALESCE(NEW.location_name_th, NEW.location_code), 12)

    END;

  END IF;

  RETURN NEW;

END;

$function$
;

-- triggers
CREATE TRIGGER trg_fnb_storage_loc_short_label BEFORE INSERT OR UPDATE ON fnb.storage_locations FOR EACH ROW EXECUTE FUNCTION fnb.trg_fill_storage_location_short_label();
CREATE TRIGGER trg_sync_storage_location_to_branch_zone AFTER INSERT OR UPDATE ON fnb.storage_locations FOR EACH ROW EXECUTE FUNCTION fnb.sync_storage_location_to_branch_zone_trg();

-- Verification only. Zones already provisioned on Cloud.
-- SELECT branch_code, location_code, zone_type, sort_order, short_label
-- FROM fnb.storage_locations
-- WHERE is_active
-- ORDER BY branch_code, sort_order;
--
-- SELECT branch_code, zone_code, mapped_location_code, sort_order
-- FROM fnb.branch_storage_zones
-- WHERE is_active
-- ORDER BY branch_code, sort_order;