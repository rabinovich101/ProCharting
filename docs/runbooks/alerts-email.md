# Alerts email: server setup and checks

The alerts service (`services/alerts`, [docs/architecture/alerts.md](../architecture/alerts.md))
is deployed by `scripts/deploy-alerts.sh` on every release. It reads its secrets from
`/etc/procharts/app.env`. Without them it evaluates alerts and records triggers but sends no
email, and the unsubscribe page answers "not available".

`app.env` is `root:ooo 0640`: the `ooo` user can read it but not write it, so these steps need
root on the VM.

## 1. Resend key (once)

In Resend: **API Keys → Create API key**, permission **Sending access**, domain
**tradingvoo.com**. Copy the key (it is shown once).

## 2. Add the two values to app.env (once)

On the VM, as a user that can `sudo`. The key is read without echo, so it stays out of the shell
history and the screen:

```bash
read -rs RESEND_KEY && echo "ALERTS_RESEND_API_KEY=$RESEND_KEY" | sudo tee -a /etc/procharts/app.env >/dev/null && unset RESEND_KEY
```

The unsubscribe secret is generated on the VM and never printed. The app and the service must
share it, and both read it from this file:

```bash
echo "ALERTS_UNSUBSCRIBE_SECRET=$(openssl rand -hex 32)" | sudo tee -a /etc/procharts/app.env >/dev/null
```

Check that both keys are there, without printing their values:

```bash
sudo grep -oE '^ALERTS_(RESEND_API_KEY|UNSUBSCRIBE_SECRET)=' /etc/procharts/app.env
```

The sender defaults to `TradingVoo <alerts@tradingvoo.com>`. To change it, add
`ALERTS_FROM_EMAIL='Name <address@tradingvoo.com>'`, quoted, because the deploy sources the file
in bash.

## 3. Apply

The next release applies them: the deploy recreates the app and the alerts container with the
new environment. To apply without waiting for a release, re-run the latest **Deploy VM** workflow
in GitHub Actions.

## 4. Check

```bash
curl -s http://127.0.0.1:8097/status
```

`"sendingConfigured": true` and `"leader": true` mean the service can send. `lastEvaluation`
counts the alerts it watches (every live, unpaused alert it can evaluate, email on or off), and
the series it read, on its last pass. Its log:

```bash
docker logs --tail=50 alerts-alerts-1
```

The outbox, read-only:

```bash
docker exec -i supabase-db psql -U postgres -d postgres -c "set default_transaction_read_only = on" -c "select status, skip_reason, count(*) from public.chart_alert_email_outbox group by 1, 2"
```

## First real email

1. On tradingvoo.com, signed in with an account whose email is confirmed, create a price alert
   that will fire soon (for example BTCUSDT 1m, Crossing a price a few dollars from the current
   one, Every time), and switch on **Notifications → Send email**. Not Greater Than or Less Than
   a level the price is already past: the open chart fires that the moment it is saved, so it
   tests the browser's claim, not the service (whose first pass of a new alert only records the
   price). Touching the level exactly is not a crossing either.
2. Once the price crosses, within a pass (15 s) the outbox row turns `sent` and the email arrives
   from `alerts@tradingvoo.com`.
3. Its **Stop emails for this alert** link opens the confirm page; **Stop emails** turns the
   alert's email off, and the alert's Notifications show it off after the next sync.

## Turning it off

Add `PROCHARTS_ALERTS_DEPLOY=off` to `app.env` to skip the deploy step, and stop the container:

```bash
docker stop alerts-alerts-1
```
