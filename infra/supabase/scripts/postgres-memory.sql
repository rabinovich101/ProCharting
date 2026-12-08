-- Apply with psql -X -v ON_ERROR_STOP=1 as the database administrator.
-- Sizes PostgreSQL's memory settings for the 20 GB VM (about 13 GB of page cache); both were the
-- image default of 128 MB. track_io_timing lets pg_stat_statements attribute read time per
-- statement. shared_buffers takes effect only after a PostgreSQL restart; the other two on reload.
-- Keep this outside schema migrations: it configures the PostgreSQL instance.
alter system set shared_buffers = '4GB';
alter system set effective_cache_size = '12GB';
alter system set track_io_timing = 'on';
select pg_reload_conf();
