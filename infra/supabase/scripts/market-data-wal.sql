-- Apply with psql -X -v ON_ERROR_STOP=1 as the database administrator.
-- These reloadable settings reduce full-page WAL writes and spread checkpoints
-- across the shared candle/scanner/data-quality workload. Durability stays on.
-- Keep this outside schema migrations: it configures the PostgreSQL instance.
alter system set wal_compression = 'on';
alter system set checkpoint_timeout = '15min';
alter system set checkpoint_completion_target = '0.9';
alter system set max_wal_size = '2GB';
alter system set min_wal_size = '256MB';
select pg_reload_conf();
