-- =============================================================================
-- rev197 — Activate Chatorn CT-NMM and lock 19g coffee dose / 55-65g yield
-- CHATORN ONLY. Lucky Cup branches and equipment heads are untouched.
-- =============================================================================

BEGIN;

UPDATE fnb.branches
   SET coffee_dose_min_g = 18.50,
       coffee_dose_max_g = 19.50,
       espresso_yield_min_g = 55.00,
       espresso_yield_max_g = 65.00,
       updated_at = now()
 WHERE brand_code = 'CHATORN';

UPDATE fnb.branches
   SET branch_status = 'ACTIVE',
       is_active = true,
       target_open_date = DATE '2027-01-07',
       updated_at = now()
 WHERE brand_code = 'CHATORN'
   AND branch_code = 'CT-NMM';

UPDATE fnb.equipment_head_configs
   SET target_dose_g = CASE
         WHEN target_dose_g = 20.00 THEN 19.00
         ELSE target_dose_g
       END,
       min_yield_g = CASE
         WHEN min_yield_g = 38.00 AND max_yield_g = 40.00 THEN 55.00
         ELSE min_yield_g
       END,
       max_yield_g = CASE
         WHEN min_yield_g = 38.00 AND max_yield_g = 40.00 THEN 65.00
         ELSE max_yield_g
       END,
       updated_at = now()
 WHERE brand_code = 'CHATORN'
   AND is_active = true
   AND (
     target_dose_g = 20.00
     OR (min_yield_g = 38.00 AND max_yield_g = 40.00)
   );

COMMIT;
