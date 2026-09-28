# PostgreSQL WAL storage on VM 102

PostgreSQL keeps its tables and indexes on the existing capacity disk. Its write-ahead
log uses an 8 GiB logical volume on the existing NVMe disk. The September 21, 2026
cutover took 1 minute 57 seconds, including a clean shutdown on the old disk.

| Purpose | Host path |
| --- | --- |
| PostgreSQL data | `/home/ooo/procharts-supabase/runtime/volumes/db/data` |
| NVMe logical volume | `/dev/vg_fast/postgres_wal` |
| NVMe filesystem mount | `/srv/postgres-wal` |
| Bind mount seen by PostgreSQL | `/home/ooo/procharts-supabase/runtime/volumes/db/data/pg_wal` |
| Container path | `/var/lib/postgresql/data/pg_wal` in `supabase-db` |
| Migration identity, settings, copy verification | `/var/tmp/procharting-wal-migration/` |
| Migration log | `/var/tmp/procharting-wal-migration.log` |

Values recorded at cutover:

| Item | Value |
| --- | --- |
| WAL filesystem UUID | `a1053d62-558f-4ea6-9537-f6e824a77b7a` |
| PostgreSQL system identifier | `7648315455613493287` |
| Reviewed migration script SHA256 | `ff97793ca32ebe0f9c095ddd4cb2dcc239272f5aeb30198489d507db1b7423a1` |

Two paths were recorded for the reviewed script:
`/var/tmp/procharting-wal-migration/reviewed-migrate-postgres-wal.sh` and
`/var/tmp/procharting-reviewed-wal-migrate.sh`. Identify it by its SHA256.
Upstream systemd ages files in `/var/tmp` after 30 days, but the Ubuntu 24.04
systemd package ships that `tmpfiles.d/tmp.conf` rule commented out. The evidence
stays unless a local tmpfiles.d rule or a manual cleanup removes it. Check that it
still exists before relying on it. The values above do not depend on it.

The filesystem mount is persisted by UUID in `/etc/fstab`, followed by the bind
mount. The reviewed script appended these lines:

```text
# ProCharting PostgreSQL WAL on dedicated NVMe.
UUID=a1053d62-558f-4ea6-9537-f6e824a77b7a /srv/postgres-wal ext4 defaults,noatime 0 2
/srv/postgres-wal /home/ooo/procharts-supabase/runtime/volumes/db/data/pg_wal none bind,x-systemd.requires-mounts-for=/srv/postgres-wal 0 0
```

It also wrote `/etc/systemd/system/docker.service.d/20-procharting-postgres-wal.conf`
with `RequiresMountsFor=` on both paths, so Docker requires both mounts before it
starts. This prevents startup against the empty directory beneath an absent mount.
No application `.env` or Compose file changed.

The original WAL directory is retained beside `pg_wal` as
`pg_wal.hdd-before-nvme-20260921T160418Z`. It is a migration-time copy, not a current
backup. The database has written new WAL since the cutover.

## Verification

Check the host mount UUID against the value above (the evidence directory also holds
it as `wal.uuid`). Check that the filesystem device number returned by `stat -c %d`
for the host mount equals the device number for the container's WAL path. Confirm
the PostgreSQL system identifier (`select system_identifier from pg_control_system()`)
matches the value above. These checks decide whether WAL placement is correct. The
evidence directory's `identity` file also records the September 21 `container_id`
and `image_id`. They match only while `supabase-db` has not been recreated since
then. `infra/supabase/scripts/supabase.sh restart` recreates it, and so does an
image change, so a different container ID alone is not a failure. Verify `fsync`
and `full_page_writes` remain enabled, and inspect effective settings in a fresh
database connection.

The reviewed script verified a clean `pg_controldata` shutdown state, an empty
checksum comparison after the durable final copy, the same cluster after startup,
and the persistent mount dependencies. A host reboot was not part of the cutover.

Monitor filesystem space and WAL retention as well as request timings and database
wait events. `max_wal_size=2GB` is a checkpoint target, not a hard disk-space limit.
At migration time there were no replication slots, `wal_keep_size=0`, and
`max_slot_wal_keep_size=4GB`. Adding replication or archiving changes capacity needs.
The remaining table/index volume still uses rotational storage.

## Rollback

Rollback requires another database interruption. Inspect the recorded system
identifier, current mounts, and migration stage before changing anything.

1. Stop the current `supabase-db` container cleanly, with no forced-kill timeout:
   `docker stop --timeout -1 supabase-db`. Do not use
   `infra/supabase/scripts/supabase.sh stop` or `restart`. They run the upstream
   Supabase `run.sh`, which removes or recreates the container through Compose
   (`docker compose down`, or `up --force-recreate` for a named service). The pinned
   upstream `db` service sets no `stop_grace_period`, so Compose force-kills
   PostgreSQL if it has not stopped within 10 seconds. Confirm the container exited
   successfully, its postmaster PID file is absent, and `pg_controldata` reports the
   system identifier above in the `shut down` state.
2. While PostgreSQL is stopped, copy **current NVMe WAL** into the retained HDD WAL
   directory with ownership, permissions, links, checksums, deletions, and durable
   writes preserved. The migration used `rsync -aHAX --numeric-ids --delete
   --checksum --fsync`. Confirm a checksum dry run reports no differences.
3. Remove the three WAL lines shown above from `/etc/fstab` (the comment, the UUID
   line and the bind line) and delete
   `/etc/systemd/system/docker.service.d/20-procharting-postgres-wal.conf`. Leave
   the other Docker and containerd drop-ins alone. Run `systemctl daemon-reload` and
   confirm `findmnt --verify` reports no errors. Confirm that
   `systemctl show docker.service -p RequiresMountsFor` no longer lists
   `/srv/postgres-wal` or the `pg_wal` path and still lists the container-runtime
   paths (`docker-dependencies.before` in the evidence directory holds the
   pre-migration value, if it still exists). Then unmount the bind with a plain
   `umount /home/ooo/procharts-supabase/runtime/volumes/db/data/pg_wal`. Never stop
   that mount unit with `systemctl stop`: while the WAL drop-in is loaded, Docker
   has `Requires=` on it, and an explicit stop of a required unit also stops
   `docker.service` and every container on the host. A plain `umount` is not a
   systemd stop job, so it does not propagate.
4. Remove the now-empty mountpoint directory and rename the verified, current HDD
   copy back to `pg_wal`. Preserve the NVMe copy for investigation.
5. Start the container again with `docker start supabase-db`. Verify cluster identity,
   durability settings, effective filesystem placement, and real candle/scanner
   requests before declaring recovery.

Never restart PostgreSQL against the untouched pre-migration WAL copy after new
writes have occurred. Do not run the one-time migration script again: its guards
deliberately reject existing storage and migration state.
