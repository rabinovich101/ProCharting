-- Two functions for chart alerts by email (docs/plans/email-alerts.md, workstream D).
--
-- unsubscribe_chart_alert_email: the email's unsubscribe link. It switches email off in the
-- alert definition itself and moves client_updated_at forward, so every browser adopts it on its
-- next pull and an older copy cannot switch it back on (055's write trigger answers PT409).
-- Switching email on again in the dialog is an ordinary edit, which clears the stamp. Service
-- role only: the app's unsubscribe route calls it after checking the link's token.
--
-- raise_chart_alert_trigger_state: an alert imported from a browser that already fired it (a
-- `once` alert, or an `every-time` alert inside its throttle) reaches the account with
-- trigger_count 0, because accounts cannot write trigger state. The browser raises the
-- account's copy to its own. Only upward, only for the owner, only for the same version of the
-- alert (client_updated_at must match), so it can never revive an alert or undo an edit's reset.
--
-- Additive only.

begin;

create or replace function public.unsubscribe_chart_alert_email(p_alert_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.chart_alerts
  set definition = jsonb_set(definition, '{notifications,email}', 'false'::jsonb, false),
      email_unsubscribed_at = coalesce(email_unsubscribed_at, now()),
      client_updated_at = greatest(now(), client_updated_at + interval '1 millisecond')
  where id = p_alert_id
    and deleted_at is null;
  return found;
end;
$$;

create or replace function public.raise_chart_alert_trigger_state(
  p_alert_id uuid,
  p_client_updated_at timestamptz,
  p_trigger_count bigint,
  p_last_triggered_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  caller_id uuid := auth.uid();
begin
  if caller_id is null then
    return false;
  end if;
  update public.chart_alerts
  set trigger_count = greatest(trigger_count, coalesce(p_trigger_count, 0)),
      last_triggered_at = case
        when p_last_triggered_at is null then last_triggered_at
        else greatest(
          coalesce(last_triggered_at, '-infinity'::timestamptz),
          least(p_last_triggered_at, now())
        )
      end
  where id = p_alert_id
    and user_id = caller_id
    and deleted_at is null
    and client_updated_at = p_client_updated_at
    and (
      trigger_count < coalesce(p_trigger_count, 0)
      or (
        p_last_triggered_at is not null
        and coalesce(last_triggered_at, '-infinity'::timestamptz) < least(p_last_triggered_at, now())
      )
    );
  return found;
end;
$$;

revoke all on function public.unsubscribe_chart_alert_email(uuid) from public, anon, authenticated;
grant execute on function public.unsubscribe_chart_alert_email(uuid) to service_role;

revoke all on function public.raise_chart_alert_trigger_state(uuid, timestamptz, bigint, timestamptz)
  from public, anon;
grant execute on function public.raise_chart_alert_trigger_state(uuid, timestamptz, bigint, timestamptz)
  to authenticated;

commit;

notify pgrst, 'reload schema';
