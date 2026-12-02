# Domain registration expiry or delegation loss

ProCharts is served at `tradingvoo.com`, registered at Namecheap (2026-12-02 09:54:51Z, for a year
at a time) and delegated to Cloudflare's nameservers `ben.ns.cloudflare.com` and
`itzel.ns.cloudflare.com`. Until 2026-12-02 it was `procharts.thefiscalwire.com`; on 2026-12-01
`thefiscalwire.com` expired and the site went dark although every server was healthy. The
examples below are from that incident: replace `thefiscalwire.com` with `tradingvoo.com` and
`procharts.thefiscalwire.com` with `tradingvoo.com` when you run them. Timeline:
[deploy-and-infra.md](../architecture/deploy-and-infra.md), "Domain registration".

The `Domain registration` workflow (`.github/workflows/domain-registration.yml`) reads the
registry twice a day and opens the issue `[Domain] tradingvoo.com registration needs
attention` 30 days before expiry or as soon as the registry nameservers change. That issue links
here.

## Recognise it

All of these held on 2026-12-01:

- Both sites fail the TLS handshake. `curl https://procharts.thefiscalwire.com/api/ready` ends
  with `SSL_connect: SSL_ERROR_SYSCALL` (LibreSSL) instead of an HTTP status.
- `dig thefiscalwire.com NS` returns `ns1.lander.d.parity.domains` and
  `ns2.lander.d.parity.domains` instead of the Cloudflare pair.
- The registry itself delegates to Namecheap's parking pair:
  `dig @a.gtld-servers.net thefiscalwire.com NS +norecurse` shows
  `dns101.registrar-servers.com` and `dns102.registrar-servers.com` in its authority section.
- `http://thefiscalwire.com/` (port 80) serves a parking page from `lander.parity.domains`, which
  read "Domain registration has expired."
- The registry record has an expiration date in the past:

  ```bash
  curl -s https://rdap.verisign.com/com/v1/domain/thefiscalwire.com | jq '{events, nameservers: [.nameservers[].ldhName], status}'
  ```

  On 2026-12-01 at 19:17Z it showed `expiration 2026-12-01T15:04:51Z`,
  `last changed 2026-12-01T15:19:49Z` and `status: ["client transfer prohibited"]`. The registrar
  replaced the nameservers 15 minutes after expiry. Four hours after expiry the registry
  expiration date had not moved. Whether it moves on its own without payment was not observed,
  which is why the monitor also checks the nameservers.

## Prove the servers are fine

Reach Cloudflare's edge directly, bypassing public DNS:

```bash
curl --resolve procharts.thefiscalwire.com:443:104.21.1.1 https://procharts.thefiscalwire.com/api/ready
```

```bash
curl --resolve thefiscalwire.com:443:104.21.1.1 https://thefiscalwire.com/api/health
```

Both answered 200 on 2026-12-01. If they fail too, the problem is not (only) the domain: follow
the outage issue and [deploy-and-infra.md](../architecture/deploy-and-infra.md), "Outage
monitoring". The health API ([health-api-access.md](health-api-access.md)) is on the same domain,
so it needs the same `--resolve` until the domain is back.

## Recover (owner)

1. Renew `thefiscalwire.com` in the Namecheap dashboard.
2. Turn on auto-renew there, with a payment method that will still be valid next December.
3. Check the nameservers under the domain's **Nameservers** setting. If they are not
   `ben.ns.cloudflare.com` and `itzel.ns.cloudflare.com`, set them back to that pair
   (Custom DNS).
4. In the Cloudflare dashboard, check the zone's status. If Cloudflare shows a different
   nameserver pair for the zone, use that pair at Namecheap instead, and set the repository
   variable `DOMAIN_REGISTRATION_NAMESERVERS` to it (comma-separated), or the monitor keeps the
   issue open.

## The Cloudflare deadline

Cloudflare's [zone status reference](https://developers.cloudflare.com/dns/zone-setups/reference/domain-status/)
(last updated 2026-04-21) says:

- A zone enters **Moved** after it fails multiple DNS checks because Cloudflare's nameservers are
  no longer on the domain's NS records.
- A Free-plan zone is deleted automatically 7 days after it entered Moved.
- A deleted zone is purged 7 days later. A purged zone cannot be restored; re-adding the domain,
  even to the same account, restores none of its settings.
- Re-adding a deleted domain gets a new nameserver pair, which then has to be set at the
  registrar (step 4 above).

When the zone entered Moved on 2026-12-01 was not recorded. Count from the delegation change at
15:19:49Z to be safe: deletion could come about 2026-12-08 and the purge about 2026-12-15.

## Confirm recovery

1. The registry shows the Cloudflare pair and a future expiration:

   ```bash
   curl -s https://rdap.verisign.com/com/v1/domain/thefiscalwire.com | jq '[.events[] | select(.eventAction == "expiration")], [.nameservers[].ldhName]'
   ```

   ```bash
   dig @a.gtld-servers.net thefiscalwire.com NS +norecurse
   ```

2. Public DNS follows once resolvers drop the cached parking answers (the registry's NS TTL is
   172800 s, the parking NS answer's was 3600 s): `dig thefiscalwire.com NS`.
3. `curl https://procharts.thefiscalwire.com/api/ready` and
   `curl https://thefiscalwire.com/api/health` answer 200 without `--resolve`.
4. Read a health snapshot through the health API
   ([health-api-access.md](health-api-access.md)) to check that nothing else broke meanwhile.
5. Run **Actions → Domain registration → Run workflow**. Its first healthy check comments
   "Recovered" and closes the issue. A dry run (the `dry_run` box) prints the decision only.

Closing the issue by hand (for example once auto-renew is on and will handle the renewal) is
respected: it stays closed until the next stage is due, which reopens it with an @-mention.
