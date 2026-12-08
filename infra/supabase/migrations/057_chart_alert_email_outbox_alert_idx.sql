-- Indexes chart_alert_email_outbox.alert_id.
--
-- alert_id references chart_alerts(id) on delete cascade (055) and was the only unindexed foreign
-- key in `public`: deleting an alert would scan the whole outbox for its rows. The table is new and
-- empty in production, so a plain (non-concurrent) create is correct.

begin;
set local lock_timeout = '5s';

create index if not exists chart_alert_email_outbox_alert_idx
  on public.chart_alert_email_outbox (alert_id);

commit;
