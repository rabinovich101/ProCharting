# PostgreSQL stop grace period on VM 102

**Status: applied on VM 102 at the owner's request on 2026-12-16, 09:21 UTC.**

- Before the recreate, the running `db` container's
  `com.docker.compose.config-hash` equalled `docker compose config --hash db`, so the recreate
  changed nothing but this setting.
- Backup: `docker-compose.yml.bak-2026-12-16`.
- The checkpoint took 42 s and the recreate 8 s. Postgres was healthy 6 s after it started, and
  `StopTimeout` reads `75`.
- The stop was clean: no `failed to exit` line, and `pg_stat_bgwriter.stats_reset` stayed at the
  06:01:55 start.
- The scanner and alerts restarted on their own when the database went away.

The first reboot with it is 2026-12-17 06:00 UTC. Confirm it with the commands under [Check](#check).

Docker stops `supabase-db` with SIGINT and kills it when its stop timeout runs out. The pinned
upstream `docker-compose.yml` sets no `stop_grace_period` on `db`, so the timeout is Docker's
default of 10 seconds. A killed PostgreSQL runs crash recovery on its next start.

Since `shared_buffers` went from 128 MB to 4 GB (`infra/supabase/scripts/postgres-memory.sql`,
in effect from the 2026-12-09 restart), the shutdown checkpoint outlasts those 10 seconds, and the
[daily reboot](../architecture/deploy-and-infra.md#vm-102-daily-reboot) killed PostgreSQL every
morning:

| Reboot at 06:00 UTC | Docker log                          | Crash recovery  |
| ------------------- | ----------------------------------- | --------------- |
| 2026-12-05 to 12-09 | clean stop                          | none            |
| 2026-12-10          | `failed to exit within 10s`, killed | about 1 minute  |
| 2026-12-11          | killed                              | about 3 minutes |
| 2026-12-12          | killed                              | about 5 minutes |

Each crash restart does three things:

- PostgreSQL refuses connections until recovery ends ("Hot standby mode is disabled").
- The cumulative statistics start empty: `n_live_tup`, `n_dead_tup`, `n_mod_since_analyze` and the
  last vacuum and analyze times. Autovacuum and autoanalyze count from zero every morning, so large
  tables rarely reach their thresholds and planner statistics go stale. On 2026-12-12
  `market_candles` showed 69,335 live rows of about 73 million, and `data_quality_events` had not
  been analyzed since 2026-12-09.
- `pg_stat_statements` starts empty, so its numbers cover less than a day.

## Check

Read-only, on VM 102 as `ooo`:

```sh
journalctl -u docker --since "2026-12-10" --no-pager | grep "failed to exit"
docker inspect -f '{{.Id}}' supabase-db
docker logs --since 2026-12-12T05:55:00Z --until 2026-12-12T06:20:00Z supabase-db 2>&1 |
  grep -c "Hot standby mode is disabled"
```

A kill line whose container ID matches `supabase-db`, or a non-zero count, means that reboot
killed PostgreSQL. In SQL, `select stats_reset from pg_stat_bgwriter;` equals the server start
time after a crash restart.

## Fix

The owner runs these on VM 102. Recreating `db` stops the database for about a minute; the other
containers reconnect on their own.

1. Back up the runtime file and add the setting below `container_name: supabase-db`:

   ```sh
   cd /home/ooo/procharts-supabase/runtime
   cp docker-compose.yml docker-compose.yml.bak-$(date +%F)
   sed -i '/^    container_name: supabase-db$/a\    stop_grace_period: 75s' docker-compose.yml
   docker compose config db | grep stop_grace_period
   ```

   The last command prints `stop_grace_period: 1m15s`.

2. Write the dirty buffers out first, so this stop is short too, then recreate `db`. It keeps the
   same image (`supabase/postgres:15.8.1.085`) and the same data and WAL mounts:

   ```sh
   docker exec supabase-db psql -U supabase_admin -d postgres -c checkpoint
   docker compose up -d --no-deps --force-recreate -t 75 db
   docker inspect -f '{{.Config.StopTimeout}}' supabase-db
   ```

   The last command prints `75`.

75 seconds stays inside systemd's stop limit for Docker on VM 102, 1 min 30 s
(`systemctl show docker -p TimeoutStopUSec`).

After the next 06:00 UTC reboot, the commands under [Check](#check) show no kill line for the new
`supabase-db` ID and a count of 0, and `stats_reset` stays at the time of the recreate.

The setting lives in the generated runtime file. `infra/supabase/scripts/supabase.sh install
--force` fetches a new copy without it: apply step 1 and step 2 again after a reinstall.

## Rollback

Restore the backup and recreate `db` the same way:

```sh
cd /home/ooo/procharts-supabase/runtime
cp docker-compose.yml.bak-<date> docker-compose.yml
docker exec supabase-db psql -U supabase_admin -d postgres -c checkpoint
docker compose up -d --no-deps --force-recreate -t 75 db
```
