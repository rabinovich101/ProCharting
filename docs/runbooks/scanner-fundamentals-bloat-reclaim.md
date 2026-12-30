# Reclaiming the scanner_fundamentals heap

**Status: completed with owner approval on 2026-10-05. Future runs still need owner's
approval before any step that writes or stops a service.**

The approved rewrite reduced the heap from 862,855,168 to 38,707,200 bytes in 35 s.
All 11,437 rows had the same before/after checksum. Scanner and data-quality were
restarted, their health checks passed, and the next fundamentals refresh succeeded.
See [the incident verification](../verification/scanner-availability-incident.md).

On 2026-10-02 `public.scanner_fundamentals` had an 823 MB heap for about 11,400 rows. The
fundamentals refresh rewrote every row every minute (1.55M updates since 08:35 UTC), and the
dead row versions were not reclaimed fast enough. The scanner's watermark query reads this heap on
every scan, so it averaged 4.6 s, with a 151 s maximum when cold.

The change-only refresh ([scanner-engine.md, Fundamentals](../architecture/scanner-engine.md#fundamentals)) stops the
rewrites of unchanged rows. It does not shrink the file. Plain `VACUUM` marks the space reusable
but keeps the pages, and a sequential scan still reads all of them. Only a table rewrite returns the
space: `VACUUM FULL` (blocking, proven here on 2026-09-21) or `pg_repack` (mostly online, only if
the extension and its client are installed).

Never put either one in a migration. A blocking rewrite there would hold the deploy that adds it,
and again every deploy that re-runs the file: an edit of an earlier file, a failed attempt, or a
forced deploy.

## Order

1. Deploy the change-only refresh.
2. Confirm the per-minute writes dropped (step 1 below). Reclaiming first lets the old write rate
   bloat the table again within hours.
3. Get the owner's approval for a window, then reclaim.

Run it outside US market hours. Off-session, the refresh writes few rows and nobody is scanning.

## Access

Read-only queries through `ssh procharts`, then:

```bash
docker exec -it supabase-db psql -U postgres -d postgres
```

`postgres` owns the table, which is enough for `VACUUM FULL`. Supabase's `postgres` role is not a
superuser; `pg_repack` needs the cluster administrator, `supabase_admin` (see
`infra/supabase/README.md`).

## 1. Confirm the fix is live (read-only)

```sql
select id, started_at, status, rows_fetched, rows_written
  from public.scanner_fundamentals_runs order by id desc limit 10;
```

`rows_fetched` must be non-null (about 11.4k) on recent runs. Off-session, `rows_written` should be
a small fraction of it. Then sample the update counter twice, five minutes apart:

```sql
select now(), n_tup_upd, n_tup_hot_upd, n_dead_tup, n_live_tup, last_autovacuum
  from pg_stat_user_tables where relname = 'scanner_fundamentals';
```

Before the fix the difference was about 11.4k per minute. If it still is, stop here: the new
release is not the one writing.

## 2. Measure and check the horizon (read-only)

```sql
select pg_size_pretty(pg_relation_size('public.scanner_fundamentals')) as heap,
       pg_size_pretty(pg_total_relation_size('public.scanner_fundamentals')) as total,
       (select count(*) from public.scanner_fundamentals) as rows;
```

Look for anything that keeps dead rows from being removed. A transaction left open in this
database blocks vacuum and page pruning. A write transaction left open in any database on the
server blocks pruning by reads.

```sql
select pid, datname, usename, application_name, client_addr, state, xact_start,
       backend_xid, backend_xmin, left(query, 120) as query
  from pg_stat_activity
 where (backend_xid is not null or backend_xmin is not null)
   and xact_start < now() - interval '5 minutes'
 order by xact_start;
select slot_name, active, xmin, catalog_xmin from pg_replication_slots;
select gid, prepared, owner, database from pg_prepared_xacts;
```

Any row here that is minutes or hours old explains why the heap grew, and it will grow again after
the reclaim. The usual one is a session `idle in transaction` with a `backend_xid`: it wrote and
never committed. Between statements such a session has no `backend_xmin`, which is why the query
checks both. Raise it with the owner first. Ending another process's transaction is a separate
decision.

## 3. Choose the method

`pg_repack` only if both checks pass:

```sql
select name, default_version, installed_version
  from pg_available_extensions where name = 'pg_repack';
```

```bash
docker exec supabase-db sh -c 'command -v pg_repack && pg_repack --version'
```

The extension version and the client version must match. `create extension pg_repack` is a schema
change and needs its own approval. `pg_repack` copies the table under triggers and takes an
ACCESS EXCLUSIVE lock only at the start and the end, so the scanner can keep running. If either
check fails, use `VACUUM FULL`.

## 4a. VACUUM FULL

This takes an ACCESS EXCLUSIVE lock for the whole rewrite: every scan and the refresh wait on it.
On 2026-09-21 it took 50.7 s for about 651 MB of total table storage (a 604 MB heap) on the same
rotating disk; compare `pg_total_relation_size` from step 2 when sizing the window. Stopping the readers and
the writer first makes this a short, clean outage instead of a queue of scans timing out at the
app's 20 s limit.

1. Note the running scanner and data-quality containers, including both colours if a blue-green
   release left two:

   ```bash
   docker ps --format '{{.Names}}\t{{.Image}}\t{{.Status}}' | grep -E 'scanner|data-quality'
   ```

2. Stop exactly those containers. Then confirm no backend still holds a lock on the table. A
   session's `query` shows only its last statement, so match on the locks, not the text:

   ```sql
   select l.pid, l.mode, l.granted, a.application_name, a.client_addr, a.backend_start, a.state
     from pg_locks l join pg_stat_activity a using (pid)
    where l.relation in ('public.scanner_fundamentals'::regclass,
                         'public.scanner_fundamentals_runs'::regclass)
      and l.pid <> pg_backend_pid();
   ```

   A lingering backend from a stopped container can be terminated only after matching its client
   address and backend start to that container, as on 2026-09-21. An autovacuum worker on the
   table yields to the lock by itself unless its query says `(to prevent wraparound)`. In that case
   wait for it to finish; do not cancel it.

3. Checksum before:

   ```sql
   select count(*) as rows,
          md5(string_agg(md5(row(symbol, name, market, currency, sector, industry, country,
              icon_url, index_ids, earnings_next_date, earnings_date, values, source_version,
              fetched_at, unconfirmed_since)::text), '' order by symbol)) as checksum
     from public.scanner_fundamentals;
   ```

4. Rewrite:

   ```sql
   set lock_timeout = '5s';
   set statement_timeout = '180s';
   vacuum (full, analyze, verbose) public.scanner_fundamentals;
   ```

   `VACUUM FULL` is atomic. If it hits either timeout, the old file stays as it was and nothing is
   lost; restart the containers and pick another window.

5. Run the same checksum. It must match exactly. Then measure again with the size query from
   step 2. On 2026-09-21, 13,401 rows took 33,751,040 bytes in total, so expect about 30 MB.

6. Start the same containers again, then verify:
   - `GET /health` on the scanner.
   - A real interactive stock scan returns rows, and a second page answers from the cache.
   - The next refresh's run row is `succeeded`, with `rows_fetched` about 11.4k.
   - With `\timing` on, `select count(*), max(fetched_at) from public.scanner_fundamentals;`
     returns in milliseconds, not seconds.

## 4b. pg_repack

With the extension created (separately approved) and the versions matching:

```bash
docker exec supabase-db pg_repack -U supabase_admin -d postgres \
  --table=public.scanner_fundamentals --wait-timeout=5 --no-kill-backend
```

The client refuses a non-superuser unless given `--no-superuser-check` (`-k`), and Supabase's
`postgres` role is not one, so this runs as `supabase_admin`. `--no-kill-backend` makes it give up
rather than terminate a scan holding the lock. Check `pg_repack --help` on the installed version
before relying on either flag. Run the
checksum before and after as in 4a. The two can differ only by rows the refresh wrote in between,
so compare it with the scanner and data-quality workers paused, or compare row counts and
`max(fetched_at)` instead. Then measure and verify as in 4a, steps 5 and 6.

## Record

Append the before and after sizes, the checksum result, the duration, and the first scan timings
to `docs/verification/scanner-recovery.md`. Follow-ups go under "Open items" in `todo.md`.
