# Outage monitor (Cloudflare Worker)

`outage-monitor.mjs` runs on Cloudflare every minute. It probes the public sites and keeps one
GitHub issue in step with a sustained outage. Nothing in it runs on the Proxmox host, VM 102 or
VM 104, so it still reports when all three die together, as they did on 2026-10-21. Design and
limits: [`docs/architecture/deploy-and-infra.md`](../../docs/architecture/deploy-and-infra.md),
"Outage monitoring".

| Setting (`wrangler.jsonc` vars) | Value |
| --- | --- |
| `SITE_URLS` | `https://procharts.thefiscalwire.com/api/ready`, `https://thefiscalwire.com/api/health` |
| `OUTAGE_MINUTES` | 10: a site failing this long, with no pass of `RECOVERY_MINUTES`, opens or reopens the issue |
| `RECOVERY_MINUTES` | 2: a pass this long ends a site's down episode; every site up this long closes the issue |
| `INCIDENT_ASSIGNEE` | `rabinovich101`: assigned on a new issue, @-mentioned on an existing one |
| `GITHUB_APP_CLIENT_ID` | The GitHub App's client ID. It is public and committed here |
| Secret `GITHUB_APP_PRIVATE_KEY` | The App's private key in PKCS#8 form |

Each down episode is reported once: the first site to fail, a second site failing later, and a
new failure after the issue was closed (by the monitor or by hand) each send one notification.
After more than 3 minutes without a check, every clock restarts.

## One-time setup

1. GitHub App (owner's account, <https://github.com/settings/apps/new>):
   - Webhook: not active.
   - Repository permissions: **Issues: Read and write**, nothing else. Metadata read is automatic.
   - Installable only on this account. Install it on **ProCharting** only.
   - Commit its client ID as `GITHUB_APP_CLIENT_ID` in `wrangler.jsonc`. Every deploy, drill
     included, reads it from there. A `--var` given once is dropped by the next plain deploy.
   - Generate a private key. GitHub downloads it in PKCS#1 form. Keep the file until the drill is
     done.
2. Log in with only the scopes a deploy needs. The token goes to the macOS keychain rather than
   a plaintext file:

   ```bash
   npx --yes wrangler@4.148.0 login --use-keyring --scopes account:read user:read workers_scripts:write workers_tail:read
   ```

3. Deploy (next section), then store the key. The owner runs this, so the key passes through no
   one else:

   ```bash
   openssl pkcs8 -topk8 -nocrypt -in ~/Downloads/<app>.private-key.pem | npx --yes wrangler@4.148.0 secret put GITHUB_APP_PRIVATE_KEY --config infra/outage-monitor/wrangler.jsonc
   ```

4. Run the alert drill below.
5. Delete the downloaded `.pem`, then `npx --yes wrangler@4.148.0 logout`.

To rotate the key: generate a new one, rerun step 3, then delete the old key in the App settings.

Why an App and not a personal token: by default GitHub sends no email about a person's own
activity ("Your own updates" is off), so an issue opened with the owner's token would normally
reach no one. The App opens it as `<app>[bot]`, the same way `github-actions[bot]` opens the
scanner incident. Email delivery still follows the owner's notification settings (Participating
set to Email), which the drill checks.

## Deploy

```bash
npx --yes wrangler@4.148.0 deploy --config infra/outage-monitor/wrangler.jsonc
```

Nothing deploys it on merge. Redeploy by hand after changing `outage-monitor.mjs` or
`wrangler.jsonc`. `workers_dev` is off and there are no routes, so the Worker has no URL. The
state (each site's last up/down change and down episode, the episodes the incident has reported,
the last check time) lives in one SQLite-backed Durable Object, the only kind the Workers Free
plan allows. It is written every minute.

After each deploy, confirm that the first summary in
`npx --yes wrangler@4.148.0 tail --config infra/outage-monitor/wrangler.jsonc` shows `"ok":true`.
A missing client ID or key fails every check with `ok:false`. That only shows in Workers Logs
and the dashboard: Cloudflare emails no one about a failed cron invocation. A failed GitHub call
is retried the next minute.

## Alert drill

The drill proves the path end to end: Cloudflare cron, probe, Durable Object, App token, issue,
email. It needs no production outage. It deploys a second Worker that watches a path that
returns 404:

```bash
npx --yes wrangler@4.148.0 deploy --config infra/outage-monitor/wrangler.jsonc \
  --name procharts-outage-monitor-drill \
  --var SITE_URLS:https://procharts.thefiscalwire.com/api/outage-monitor-drill \
  --var OUTAGE_MINUTES:1 --var INCIDENT_KEY:site-outage-drill \
  --var "INCIDENT_TITLE:[Outage drill] Alert path test"
openssl pkcs8 -topk8 -nocrypt -in ~/Downloads/<app>.private-key.pem | npx --yes wrangler@4.148.0 secret put GITHUB_APP_PRIVATE_KEY --config infra/outage-monitor/wrangler.jsonc --name procharts-outage-monitor-drill
npx --yes wrangler@4.148.0 tail procharts-outage-monitor-drill
```

1. A new Worker's cron can take up to 15 minutes to start firing. About 2 minutes after the
   first summary in `tail`, an `[Outage drill]` issue assigned to the owner opens. It is a
   separate issue from the production incident.
2. Point the drill at a healthy path. Repeat every `--var`, because a deploy keeps none from the
   previous one:

   ```bash
   npx --yes wrangler@4.148.0 deploy --config infra/outage-monitor/wrangler.jsonc \
     --name procharts-outage-monitor-drill \
     --var SITE_URLS:https://procharts.thefiscalwire.com/api/ready \
     --var OUTAGE_MINUTES:1 --var INCIDENT_KEY:site-outage-drill \
     --var "INCIDENT_TITLE:[Outage drill] Alert path test"
   ```

   About 2 minutes later the issue closes with a "Recovered" line.
3. `npx --yes wrangler@4.148.0 delete procharts-outage-monitor-drill`.

## Remove

`npx --yes wrangler@4.148.0 delete --config infra/outage-monitor/wrangler.jsonc`, then uninstall
and delete the GitHub App.
