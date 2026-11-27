-- Seder time rules (docs/decisions.md, "זמני הסדרים: כללים", 25.11). The weekly table (seder_schedules) stays the base.
-- A rule belongs to one seder and gives it another start and / or end time on the dates it applies to: chosen weekdays and / or
-- Rosh Chodesh, a date range, New York winter time (EST) or summer time (EDT). All the chosen conditions must hold. Inside the
-- days condition: one of the weekdays OR (when marked) Rosh Chodesh; no weekdays and no Rosh Chodesh = every day.
-- Several rules on the same seder and date: each time on its own, the last rule in the list (sort_order) that sets it wins.
-- A rule never creates a seder: it only changes a seder already held that day (src/schedule.mjs, slotsBetween).
-- The same base_log trigger as the weekly table, so the server's cache and the mesh windows follow a save at once.
-- No data is deleted or rewritten here: one new table, and one new column on sedarim ('all' for every existing seder).
CREATE TABLE seder_rules (
  id           bigserial PRIMARY KEY,
  seder_id     text NOT NULL REFERENCES sedarim(id),
  sort_order   int  NOT NULL DEFAULT 0,
  weekdays     int[] NOT NULL DEFAULT '{}' CHECK (weekdays <@ ARRAY[0, 1, 2, 3, 4, 5, 6]),   -- 0 = Sunday ... 6 = Saturday (night)
  rosh_chodesh boolean NOT NULL DEFAULT false,                                               -- the 1st of a Hebrew month, and the 30th of the month before
  from_date    date,
  until_date   date,
  season       text NOT NULL DEFAULT 'all' CHECK (season IN ('all', 'winter', 'summer')),   -- by New York time at 12:00 of the date
  starts_at    time,
  ends_at      time,
  is_active    boolean NOT NULL DEFAULT true,
  note         text,
  created_by   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   text,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (starts_at IS NOT NULL OR ends_at IS NOT NULL),
  CHECK (from_date IS NULL OR until_date IS NULL OR from_date <= until_date)
);
CREATE INDEX seder_rules_order_idx ON seder_rules (sort_order, id);
CREATE TRIGGER base_log AFTER INSERT OR UPDATE OR DELETE ON seder_rules FOR EACH STATEMENT EXECUTE FUNCTION log_base_change();

-- A seder held only in winter time or only in summer time (next to active_from / active_until), e.g. נגלה מוצ"ש in winter time.
-- 'all' = always (by the dates alone). Nothing live changes here: every seder starts as 'all'.
ALTER TABLE sedarim ADD COLUMN active_season text NOT NULL DEFAULT 'all' CHECK (active_season IN ('all', 'winter', 'summer'));
