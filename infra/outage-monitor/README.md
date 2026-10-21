# Outage monitor (Cloudflare Worker)

`outage-monitor.mjs` runs on Cloudflare every minute. It probes the public sites and keeps one
GitHub issue in step with a sustained outage. Nothing in it runs on the Proxmox host, VM 102 or
VM 104, so it still reports when all three die together, as they did on 2026-10-21. Design and
limits: [`docs/architecture/deploy-and-infra.md`](../../docs/architecture/deploy-and-infra.md),
"Outage monitoring".

| Setting (`wrangler.jsonc` vars) | Value |
| --- | --- |
| `SITE_URLS` | `https://procharts.thefiscalwire.com/api/ready`, `https://thefiscalwire.com/api/health` |
| `OUTAGE_MINUTES` | 10: a site down this long opens or reopens the issue |
| `RECOVERY_MINUTES` | 2: every site up this long closes it |
| `INCIDENT_ASSIGNEE` | `rabinovich101`: assignment makes GitHub email the owner |
| `GITHUB_APP_CLIENT_ID` | The GitHub App's client ID (public) |
| Secret `GITHUB_APP_PRIVATE_KEY` | The App's private key in PKCS#8 form |

## One-time setup

1. GitHub App (owner's account, <https://github.com/settings/apps/new>):
   - Webhook: not active.
   - Repository permissions: **Issues: Read and write**, nothing else. Metadata read is automatic.
   - Installable only on this account. Install it on **ProCharting** only.
   - Copy the client ID into `GITHUB_APP_CLIENT_ID` in `wrangler.jsonc`.
   - Generate a private key. GitHub downloads it in PKCS#1 form.
2. `npx wrangler login` on the machine that deploys.
3. Deploy (next section), then store the key. The owner runs this, so the key passes through no
   one else:

   ```bash
   openssl pkcs8 -topk8 -nocrypt -in ~/Downloads/<app>.private-key.pem | npx --yes wrangler@4.148.0 secret put GITHUB_APP_PRIVATE_KEY --config infra/outage-monitor/wrangler.jsonc
   ```

   Then delete the downloaded `.pem`. To rotate, generate a new key, rerun the command and delete
   the old key in the App settings.

Why an App and not a personal token: GitHub never notifies people about their own activity. An
issue opened and assigned with the owner's own token would send the owner no email. The App opens
it as `<app>[bot]`, the same way `github-actions[bot]` opens the scanner incident.

## Deploy

```bash
npx --yes wrangler@4.148.0 deploy --config infra/outage-monitor/wrangler.jsonc
```

Nothing deploys it on merge. Redeploy by hand after changing `outage-monitor.mjs` or
`wrangler.jsonc`. `workers_dev` is off and there are no routes, so the Worker has no URL. The
state (each site's last up/down change, the incident number) lives in one SQLite-backed Durable
Object, the only kind the Workers Free plan allows.

Logs: Cloudflare dashboard, Workers & Pages, `procharts-outage-monitor`, Logs, or
`npx --yes wrangler@4.148.0 tail --config infra/outage-monitor/wrangler.jsonc`. Each minute
logs one JSON summary. A failed GitHub call marks that invocation failed and is retried the next
minute.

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
# The owner stores the key on the drill Worker too (same command as above, plus --name).
```

1. Within about 2 minutes, an `[Outage drill]` issue assigned to the owner opens. It is a separate
   issue from the production incident.
2. Redeploy the drill with `SITE_URLS:https://procharts.thefiscalwire.com/api/ready`. About 2
   minutes later the issue closes with a "Recovered" line.
3. `npx --yes wrangler@4.148.0 delete --name procharts-outage-monitor-drill`.

## Remove

`npx --yes wrangler@4.148.0 delete --config infra/outage-monitor/wrangler.jsonc`, then uninstall
and delete the GitHub App.
