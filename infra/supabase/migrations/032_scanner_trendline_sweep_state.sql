-- When each Auto Trend Line settings set was last swept, so a lost sweep repairs itself.
--
-- A set's values reach `scanner_metrics` through one full-interval sweep enqueued when the set is
-- first registered. That sweep was a one-shot side effect of the registry row appearing, and a
-- registry row is durable while a sweep is not -- so anything that lost the sweep left the set
-- permanently dark: the registry says "the snapshot carries this", `refine.ts` therefore stops
-- rebuilding it per scan, and every scan reports "Auto trend lines are being calculated" forever
-- because no further sweep is ever enqueued. Three ordinary things lost it: a restart between the
-- registry insert and the enqueue, a worker lease swallowing the enqueue for the series it held,
-- and the worker's five-second settings cache writing a batch of rows without the new keys.
--
-- `swept_at` makes the sweep a claim rather than a side effect. A scan that still sees rows
-- missing the set's ready marker re-claims the sweep once the retry window has passed, so the
-- repair is driven by the observed state of the snapshot instead of by an event that may not have
-- happened. NULL means "never swept", which is also what a repaired row is reset to: an `options`
-- column that drifted from its signature produced values under the right keys from the wrong
-- geometry, and those have to be recomputed rather than trusted.
alter table public.scanner_trendline_settings
  add column if not exists swept_at timestamptz;

comment on column public.scanner_trendline_settings.swept_at is
  'When a full-interval refresh sweep was last claimed for this set; NULL means never swept, so the next scan that finds rows missing its values claims one.';
