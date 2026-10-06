import { setTimeout as delay } from 'node:timers/promises';

import type { PoolClient } from 'pg';

export const SCANNER_WORKER_ADVISORY_LOCK_KEYS = [0x50524348, 0x53434e52] as const;
export const DEFAULT_SCANNER_LEADER_HEARTBEAT_INTERVAL_MS = 5_000;
export const DEFAULT_SCANNER_LEADER_HEARTBEAT_TIMEOUT_MS = 3_000;

const LOCK_SQL = 'select pg_advisory_lock($1::integer, $2::integer)';
const UNLOCK_SQL =
  'select pg_advisory_unlock($1::integer, $2::integer) as unlocked';
const HEARTBEAT_SQL = 'select 1';
// PostgreSQL notices a dead client only when it next reads the socket. A statement running on this
// session -- activation's stale-series sweep, which has taken 25-60 minutes -- keeps executing after
// the leader is killed and keeps this session's lock until it ends, which on 2026-10-01 held the
// lock past the incoming container's healthcheck budget. The check polls the socket every 2s during
// statements and lock waits; the keepalives catch a peer that vanished without a FIN.
const DEAD_CLIENT_CHECK_SQL = `set client_connection_check_interval = '2s';
  set tcp_keepalives_idle = 10; set tcp_keepalives_interval = 5; set tcp_keepalives_count = 3`;

class ScannerLeaderHeartbeatTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Scanner leader heartbeat timed out after ${timeoutMs}ms.`);
    this.name = 'ScannerLeaderHeartbeatTimeoutError';
  }
}

export type AdvisoryLockClient = Pick<PoolClient, 'query' | 'on' | 'off' | 'release'>;

export interface ScannerWorkerLeaderOptions {
  connect(): Promise<AdvisoryLockClient>;
  onLeadershipStart(
    signal: AbortSignal,
    client: AdvisoryLockClient,
  ): Promise<void> | void;
  onLeadershipEnd(): Promise<void> | void;
  lockKeys?: readonly [number, number];
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
}

/**
 * Owns one PostgreSQL session for the complete scanner worker lifecycle. PostgreSQL queues duplicate
 * sessions inside `pg_advisory_lock`, so a waiting pod takes over as soon as the leader unlocks or
 * its session disappears. A bounded heartbeat on that same session detects silent partitions, and
 * the dedicated client is never returned to the pool while it owns a lock.
 */
export class ScannerWorkerLeader {
  private readonly options: ScannerWorkerLeaderOptions;
  private active: Promise<void> | null = null;
  private client: AdvisoryLockClient | null = null;
  private leadershipController: AbortController | null = null;
  private releaseLeadership: (() => void) | null = null;
  private acquired = false;
  private releasedClient = false;
  private stopping = false;
  private heartbeatInFlight = false;
  private destroyClientOnRelease = false;
  private readonly heartbeatIntervalMs: number;
  private readonly heartbeatTimeoutMs: number;

  constructor(options: ScannerWorkerLeaderOptions) {
    this.options = options;
    this.heartbeatIntervalMs = Math.max(
      1,
      Math.floor(options.heartbeatIntervalMs ?? DEFAULT_SCANNER_LEADER_HEARTBEAT_INTERVAL_MS),
    );
    this.heartbeatTimeoutMs = Math.max(
      1,
      Math.floor(options.heartbeatTimeoutMs ?? DEFAULT_SCANNER_LEADER_HEARTBEAT_TIMEOUT_MS),
    );
  }

  start(): Promise<void> {
    if (this.active) return this.active;
    this.stopping = false;
    this.acquired = false;
    this.releasedClient = false;
    this.heartbeatInFlight = false;
    this.destroyClientOnRelease = false;
    const active = this.run();
    this.active = active;
    active.then(
      () => {
        if (this.active === active) this.active = null;
      },
      () => {
        if (this.active === active) this.active = null;
      },
    );
    return active;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    // An unlock queued behind a partitioned heartbeat could never run. Preserve the handover order
    // by marking the session for destruction after worker cleanup rather than releasing it here.
    if (this.acquired && this.heartbeatInFlight) this.destroyClientOnRelease = true;
    this.leadershipController?.abort();
    this.releaseLeadership?.();

    // Destroying a checked-out client is node-postgres' supported way to cancel a session blocked
    // in pg_advisory_lock. Session teardown also guarantees PostgreSQL cannot retain the lock.
    if (this.client && !this.acquired && !this.releasedClient) {
      this.releasedClient = true;
      this.client.release(true);
    }
    await this.active;
  }

  private async run(): Promise<void> {
    const lockKeys = this.options.lockKeys ?? SCANNER_WORKER_ADVISORY_LOCK_KEYS;
    let client: AdvisoryLockClient | null = null;
    let connectionFailed = false;
    let leadershipStarted = false;
    let leadershipStart: Promise<void> | null = null;
    let heartbeat: Promise<void> | null = null;
    let runFailure: unknown;
    let cleanupFailure: unknown;
    let rejectConnectionLost!: (error: Error) => void;
    const connectionLost = new Promise<never>((_resolve, reject) => {
      rejectConnectionLost = reject;
    });
    const onClientError = (error: Error): void => {
      connectionFailed = true;
      this.leadershipController?.abort();
      rejectConnectionLost(error);
    };

    try {
      client = await this.options.connect();
      this.client = client;
      if (this.stopping) {
        this.releasedClient = true;
        client.release();
        return;
      }

      // `on`, not `once`: a server-side termination of the idle session emits twice (the FATAL
      // message, then "Connection terminated unexpectedly" when the socket ends), and pg-pool
      // detached its own listener at checkout. The `finally` below removes this one.
      client.on('error', onClientError);
      try {
        await Promise.race([client.query(DEAD_CLIENT_CHECK_SQL), connectionLost]);
      } catch (error) {
        // A safeguard, not a precondition: without it a killed leader frees the lock only once its
        // in-flight statement ends. A lost connection fails the lock query below as before.
        if (!connectionFailed && !this.stopping) {
          console.warn('[scanner] could not enable dead-client checks on the worker lock session:', error);
        }
      }
      await Promise.race([client.query(LOCK_SQL, [...lockKeys]), connectionLost]);
      if (this.stopping) return;
      this.acquired = true;

      this.leadershipController = new AbortController();
      leadershipStarted = true;
      leadershipStart = Promise.resolve(
        this.options.onLeadershipStart(this.leadershipController.signal, client),
      );
      await Promise.race([leadershipStart, connectionLost]);
      if (connectionFailed) await connectionLost;

      if (!this.stopping && !connectionFailed) {
        heartbeat = this.monitorHeartbeat(client, this.leadershipController.signal).catch((error) => {
          connectionFailed = true;
          this.leadershipController?.abort();
          rejectConnectionLost(error);
        });
        const leadershipReleased = new Promise<void>((resolve) => {
          this.releaseLeadership = resolve;
        });
        await Promise.race([leadershipReleased, connectionLost, heartbeat]);
        if (connectionFailed) await connectionLost;
      }
    } catch (error) {
      // A destroyed pending-acquisition client is the expected cancellation path on SIGTERM.
      if (!(this.stopping && !this.acquired && this.releasedClient)) runFailure = error;
    } finally {
      this.releaseLeadership = null;
      this.leadershipController?.abort();
      await heartbeat?.catch(() => {});
      this.leadershipController = null;

      if (leadershipStarted) {
        // The callback contract uses this same session for activation queries and observes the
        // abort signal, so a broken lock connection also settles activation before worker cleanup.
        await leadershipStart?.catch(() => {});
        try {
          await this.options.onLeadershipEnd();
        } catch (error) {
          cleanupFailure = error;
        }
      }

      if (
        client &&
        this.acquired &&
        !connectionFailed &&
        !this.destroyClientOnRelease &&
        !this.releasedClient
      ) {
        try {
          const result = await client.query(UNLOCK_SQL, [...lockKeys]);
          if (result.rows[0]?.unlocked !== true) {
            throw new Error('PostgreSQL did not release the scanner worker advisory lock.');
          }
        } catch (error) {
          cleanupFailure = cleanupFailure
            ? new AggregateError([cleanupFailure, error], 'Scanner worker leadership cleanup failed.')
            : error;
          connectionFailed = true;
        }
      }

      this.acquired = false;
      if (client) client.off('error', onClientError);
      if (client && !this.releasedClient) {
        this.releasedClient = true;
        client.release(connectionFailed || this.destroyClientOnRelease);
      }
      this.client = null;
      this.heartbeatInFlight = false;
      this.destroyClientOnRelease = false;
    }

    if (runFailure && cleanupFailure) {
      throw new AggregateError(
        [runFailure, cleanupFailure],
        'Scanner worker leadership and cleanup failed.',
      );
    }
    if (runFailure) throw runFailure;
    if (cleanupFailure) throw cleanupFailure;
  }

  private async monitorHeartbeat(
    client: AdvisoryLockClient,
    signal: AbortSignal,
  ): Promise<void> {
    while (!signal.aborted) {
      try {
        await delay(this.heartbeatIntervalMs, undefined, { signal });
      } catch (error) {
        if (signal.aborted) return;
        throw error;
      }
      if (signal.aborted) return;

      this.heartbeatInFlight = true;
      try {
        await this.queryHeartbeat(client, signal);
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ScannerLeaderHeartbeatTimeoutError) throw error;
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Scanner leader heartbeat failed: ${message}`, { cause: error });
      } finally {
        this.heartbeatInFlight = false;
      }
    }
  }

  private async queryHeartbeat(
    client: AdvisoryLockClient,
    signal: AbortSignal,
  ): Promise<void> {
    let deadlineTimer: NodeJS.Timeout | undefined;
    let removeAbortListener: (() => void) | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      deadlineTimer = setTimeout(
        () => reject(new ScannerLeaderHeartbeatTimeoutError(this.heartbeatTimeoutMs)),
        this.heartbeatTimeoutMs,
      );
    });
    const cancelled = new Promise<never>((_resolve, reject) => {
      const onAbort = (): void => reject(new Error('Scanner leader heartbeat cancelled.'));
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      removeAbortListener = (): void => signal.removeEventListener('abort', onAbort);
    });

    try {
      await Promise.race([client.query(HEARTBEAT_SQL), deadline, cancelled]);
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer);
      removeAbortListener?.();
    }
  }
}
