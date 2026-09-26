import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';

import {
  BREADTH_PERIODS,
  breadthStoredAlgorithm,
  classifyBreadthMembership,
  toBreadthMembership,
  type BreadthPeriodSession,
  type BreadthUniverseId,
} from '../src/breadth.ts';
import {
  BREADTH_FAILURE_BACKOFF_MS,
  BREADTH_FULL_BUILD_FROM,
  BreadthLeaseLostError,
  BreadthWorker,
  breadthNightWindowStart,
  routeBreadthMarks,
  type BreadthBuildWrite,
  type BreadthTailWrite,
  type BreadthWorkerDependencies,
  type BreadthWorkerOptions,
  type StoredBreadthUniverse,
} from '../src/breadth-worker.ts';
import type { Db } from '../src/db.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** 15:00 UTC, outside the default 02:00-12:00 night window. */
const AFTERNOON = Date.UTC(2026, 8, 24, 15);
const TICK_MS = 30_000;
/** The one session the fake kernel reports; its counts are the chunk's member count. */
const SESSION_TIME = Date.UTC(2026, 8, 23, 13, 30);

const members = (prefix: string, count: number): string[] =>
  Array.from({ length: count }, (_, index) => `${prefix}${String(index).padStart(4, '0')}`);

/**
 * The worker's database, in memory: the same state transitions as the SQL in breadth-worker.ts
 * and recordBreadthMembership, with a clock the kernel reads and the pacing sleeps advance.
 */
class FakeBreadthStore {
  now: number;
  readonly universes = new Map<BreadthUniverseId, StoredBreadthUniverse>();
  readonly marks = new Map<string, number>();
  /** False while another worker holds the lease. */
  leaseAvailable = true;
  /** Renewals that succeed before the lease is lost; Infinity keeps it. */
  renewalsLeft = Number.POSITIVE_INFINITY;
  readDurationMs = 1_000;
  readonly failingSymbols = new Set<string>();
  readonly reads: Array<{ symbols: string[]; fromTime: number; minPriorRows: number }> = [];
  readonly sleeps: number[] = [];
  readonly builds: BreadthBuildWrite[] = [];
  readonly tails: BreadthTailWrite[] = [];
  /** Runs inside each kernel read, before it returns. */
  onRead: (() => Promise<void>) | null = null;

  constructor(now: number) {
    this.now = now;
  }

  /** A built universe as a completed build leaves it. */
  addBuilt(
    universe: BreadthUniverseId,
    symbols: string[],
    overrides: Partial<StoredBreadthUniverse> = {},
  ): StoredBreadthUniverse {
    const membership = toBreadthMembership(symbols);
    const row: StoredBreadthUniverse = {
      universe,
      symbols: membership.symbols,
      symbolsHash: membership.hash,
      memberCount: membership.symbols.length,
      pendingSymbols: null,
      pendingHash: null,
      pendingSince: null,
      algorithm: breadthStoredAlgorithm(universe),
      rebuiltAt: this.now - DAY_MS,
      changedFrom: null,
      claimedFrom: null,
      tailWrittenAt: null,
      historyChanges: 0,
      historyChangesBuilt: 0,
      ...overrides,
    };
    this.universes.set(universe, row);
    return row;
  }

  /** The `/breadth` handler's push, with `recordBreadthMembership`'s rules. */
  push(universe: BreadthUniverseId, symbols: string[]): void {
    const membership = toBreadthMembership(symbols);
    const row = this.universes.get(universe) ?? null;
    const change = classifyBreadthMembership(row, membership);
    if (change === 'registered') {
      this.addBuilt(universe, symbols, { algorithm: null, rebuiltAt: null });
    } else if (row && change === 'pending') {
      row.pendingSymbols = membership.symbols;
      row.pendingHash = membership.hash;
      row.pendingSince = this.now;
    } else if (row && change === 'reverted') {
      row.pendingSymbols = null;
      row.pendingHash = null;
      row.pendingSince = null;
    }
  }

  private renew(): boolean {
    if (this.renewalsLeft <= 0) return false;
    this.renewalsLeft -= 1;
    return true;
  }

  private fence(): void {
    if (!this.renew()) throw new BreadthLeaseLostError();
  }

  dependencies(): BreadthWorkerDependencies {
    return {
      acquireLease: async () => this.leaseAvailable,
      renewLease: async () => this.renew(),
      loadUniverses: async () =>
        [...this.universes.values()].map((universe) => structuredClone(universe)),
      takeMarks: async (_owner, _leaseMs, route) => {
        this.fence();
        const routed = route(
          [...this.marks].map(([symbol, changedFrom]) => ({ symbol, changedFrom })),
        );
        for (const [universe, changedFrom] of routed) {
          const row = this.universes.get(universe)!;
          row.changedFrom = Math.min(row.changedFrom ?? changedFrom, changedFrom);
        }
        this.marks.clear();
        return routed;
      },
      claimTail: async (_owner, _leaseMs, universe) => {
        this.fence();
        const row = this.universes.get(universe);
        if (!row || row.rebuiltAt === null) return null;
        if (row.changedFrom === null && row.claimedFrom === null) return null;
        row.claimedFrom = Math.min(
          row.claimedFrom ?? Number.POSITIVE_INFINITY,
          row.changedFrom ?? Number.POSITIVE_INFINITY,
        );
        row.changedFrom = null;
        return { claimedFrom: row.claimedFrom, symbols: row.symbols, symbolsHash: row.symbolsHash };
      },
      readSessionCounts: async (symbols, fromTime, minPriorRows) => {
        this.reads.push({ symbols: [...symbols], fromTime, minPriorRows });
        this.now += this.readDurationMs;
        await this.onRead?.();
        if (symbols.some((symbol) => this.failingSymbols.has(symbol))) {
          throw new Error('kernel read failed');
        }
        return BREADTH_PERIODS.map(
          (period): BreadthPeriodSession => ({
            period,
            time: SESSION_TIME,
            counted: symbols.length,
            aboveOpen: symbols.length,
            aboveHigh: symbols.length,
            aboveLow: 0,
            aboveClose: symbols.length,
          }),
        );
      },
      commitTail: async (_owner, _leaseMs, write) => {
        this.fence();
        const row = this.universes.get(write.universe);
        if (!row || row.symbolsHash !== write.symbolsHash) return false;
        row.claimedFrom = null;
        row.tailWrittenAt = write.writtenAt;
        if (write.historyChange) row.historyChanges += 1;
        this.tails.push(write);
        return true;
      },
      commitBuild: async (_owner, _leaseMs, write) => {
        this.fence();
        const row = this.universes.get(write.universe);
        if (!row) return false;
        row.symbols = write.symbols;
        row.symbolsHash = write.symbolsHash;
        row.memberCount = write.symbols.length;
        if (row.pendingHash === write.symbolsHash) {
          row.pendingSymbols = null;
          row.pendingHash = null;
          row.pendingSince = null;
        }
        row.algorithm = write.algorithm;
        row.rebuiltAt = write.startedAt;
        row.historyChangesBuilt = Math.max(row.historyChangesBuilt, write.historyChangesRead);
        this.builds.push(write);
        return true;
      },
      now: () => this.now,
      sleep: async (ms, signal) => {
        signal.throwIfAborted();
        this.sleeps.push(ms);
        this.now += ms;
        await yieldToEventLoop();
      },
    };
  }
}

const createWorker = (
  store: FakeBreadthStore,
  options: Omit<BreadthWorkerOptions, 'dependencies'> = {},
): BreadthWorker =>
  new BreadthWorker({} as Db, {
    workerId: 'worker-test',
    ...options,
    dependencies: store.dependencies(),
  });

/** Runs one tick, then moves the clock to the next one. */
const tick = async (worker: BreadthWorker, store: FakeBreadthStore): Promise<void> => {
  await worker.runOnce();
  store.now += TICK_MS;
};

const silenceConsole = (context: TestContext): void => {
  context.mock.method(console, 'log', () => {});
  context.mock.method(console, 'warn', () => {});
  context.mock.method(console, 'error', () => {});
};

test('the night window opens at its start hour and closes before its end hour', () => {
  const at = (day: number, hour: number, minute = 0): number =>
    Date.UTC(2026, 8, day, hour, minute);
  assert.equal(breadthNightWindowStart(at(24, 1, 59), 2, 12), null);
  assert.equal(breadthNightWindowStart(at(24, 2), 2, 12), at(24, 2));
  assert.equal(breadthNightWindowStart(at(24, 11, 59), 2, 12), at(24, 2));
  assert.equal(breadthNightWindowStart(at(24, 12), 2, 12), null);
  // A window that wraps past midnight opened the evening before.
  assert.equal(breadthNightWindowStart(at(24, 23, 30), 22, 6), at(24, 22));
  assert.equal(breadthNightWindowStart(at(25, 5, 59), 22, 6), at(24, 22));
  assert.equal(breadthNightWindowStart(at(25, 6), 22, 6), null);
  assert.equal(breadthNightWindowStart(at(24, 3), 3, 3), null);
});

test('marks route to every universe whose built or pending list holds the symbol', () => {
  const routed = routeBreadthMarks(
    [
      { symbol: 'AAA', changedFrom: 300 },
      { symbol: 'CCC', changedFrom: 100 },
      { symbol: 'DDD', changedFrom: 200 },
      { symbol: 'ZZZ', changedFrom: 50 },
    ],
    [
      { universe: 'sp500', symbols: ['AAA', 'BBB'], pendingSymbols: ['AAA', 'BBB', 'CCC'] },
      { universe: 'djia', symbols: ['AAA', 'DDD'], pendingSymbols: null },
      { universe: 'djta', symbols: ['EEE'], pendingSymbols: null },
    ],
  );
  assert.deepEqual(
    routed,
    new Map([
      ['sp500', 100],
      ['djia', 200],
    ]),
  );
});

test('a tick takes every mark, routes pending-list members, and clears the rest', async () => {
  const store = new FakeBreadthStore(AFTERNOON);
  // A recent tail pass keeps the tick from claiming what it routed.
  store.addBuilt('sp500', ['AAA', 'BBB'], {
    pendingSymbols: ['AAA', 'BBB', 'CCC'],
    pendingHash: toBreadthMembership(['AAA', 'BBB', 'CCC']).hash,
    pendingSince: AFTERNOON,
    tailWrittenAt: AFTERNOON,
  });
  store.addBuilt('djia', ['DDD'], { tailWrittenAt: AFTERNOON });
  store.marks.set('CCC', SESSION_TIME);
  store.marks.set('ZZZ', SESSION_TIME - DAY_MS);

  await createWorker(store).runOnce();

  assert.equal(store.universes.get('sp500')!.changedFrom, SESSION_TIME);
  assert.equal(store.universes.get('djia')!.changedFrom, null);
  assert.equal(store.marks.size, 0);
  assert.equal(store.tails.length, 0);
});

test('a worker without the lease stays idle', async () => {
  const store = new FakeBreadthStore(AFTERNOON);
  store.push('sp500', members('S5', 30));
  store.marks.set('S50000', SESSION_TIME);
  store.leaseAvailable = false;

  await createWorker(store).runOnce();

  assert.equal(store.reads.length, 0);
  assert.equal(store.marks.size, 1);
});

test('builds run first builds, then kernel changes, then settled lists, then night work', async (context) => {
  silenceConsole(context);
  const store = new FakeBreadthStore(AFTERNOON);
  store.addBuilt('djua', members('DU', 15), {
    historyChanges: 1,
    rebuiltAt: AFTERNOON - 2 * DAY_MS,
  });
  store.addBuilt('nasdaq100', members('ND', 100), {
    pendingSymbols: members('ND', 101),
    pendingHash: toBreadthMembership(members('ND', 101)).hash,
    pendingSince: AFTERNOON - 20 * MINUTE_MS,
  });
  store.addBuilt('djia', members('DI', 30), { algorithm: 'exact-sum-v0:min0' });
  store.push('sp500', members('S5', 500));
  store.push('djta', members('DT', 20));
  const worker = createWorker(store);

  for (let index = 0; index < 6; index += 1) await tick(worker, store);
  assert.deepEqual(
    store.builds.map((build) => build.universe),
    // Within a priority the smaller universe goes first.
    ['djta', 'sp500', 'djia', 'nasdaq100'],
  );
  assert.deepEqual(store.builds[3]!.symbols, members('ND', 101));
  assert.equal(store.universes.get('nasdaq100')!.pendingSymbols, null);

  store.now = Date.UTC(2026, 8, 25, 3);
  await tick(worker, store);
  assert.equal(store.builds.at(-1)!.universe, 'djua');
  assert.equal(store.universes.get('djua')!.historyChangesBuilt, 1);
});

test('a build reads 25-member chunks at half duty and adopts the summed counts', async (context) => {
  silenceConsole(context);
  const store = new FakeBreadthStore(AFTERNOON);
  store.readDurationMs = 2_000;
  store.push('us-stocks', members('MM', 60));

  await createWorker(store).runOnce();

  assert.deepEqual(
    store.reads.map((read) => read.symbols.length),
    [25, 25, 10],
  );
  assert.ok(store.reads.every((read) => read.fromTime === BREADTH_FULL_BUILD_FROM));
  assert.ok(store.reads.every((read) => read.minPriorRows === 125));
  // Each pause is as long as the chunk before it; the last chunk goes straight to the commit.
  assert.deepEqual(store.sleeps, [2_000, 2_000]);
  const [build] = store.builds;
  assert.equal(build!.algorithm, 'exact-sum-v1:min125');
  assert.equal(build!.startedAt, AFTERNOON);
  assert.equal(build!.sessions.length, BREADTH_PERIODS.length);
  assert.ok(build!.sessions.every((session) => session.counted === 60));
  assert.equal(store.universes.get('us-stocks')!.rebuiltAt, AFTERNOON);
});

test('night work runs only in the window and at most once per universe per night', async (context) => {
  silenceConsole(context);
  const store = new FakeBreadthStore(AFTERNOON);
  store.addBuilt('sp600', members('S6', 40), { historyChanges: 2, historyChangesBuilt: 1 });
  store.addBuilt('sp400', members('S4', 40), { rebuiltAt: AFTERNOON - 8 * DAY_MS });
  store.addBuilt('sp100', members('S1', 40), { rebuiltAt: AFTERNOON - 5 * DAY_MS });
  store.addBuilt('us-stocks', members('MM', 40), {
    pendingSymbols: members('MM', 41),
    pendingHash: toBreadthMembership(members('MM', 41)).hash,
    pendingSince: AFTERNOON - HOUR_MS,
  });
  const worker = createWorker(store);

  for (let index = 0; index < 4; index += 1) await tick(worker, store);
  assert.equal(store.builds.length, 0, 'no night work in the afternoon');

  store.now = Date.UTC(2026, 8, 25, 1, 59);
  await tick(worker, store);
  assert.equal(store.builds.length, 0, 'the window opens at 02:00');

  store.now = Date.UTC(2026, 8, 25, 2, 30);
  for (let index = 0; index < 6; index += 1) await tick(worker, store);
  assert.deepEqual(store.builds.map((build) => build.universe).sort(), [
    'sp400',
    'sp600',
    'us-stocks',
  ]);
  assert.deepEqual(store.universes.get('us-stocks')!.symbols, members('MM', 41));

  // A new deep change the same night waits for the next one.
  store.universes.get('sp600')!.historyChanges += 1;
  store.now = Date.UTC(2026, 8, 25, 11, 0);
  for (let index = 0; index < 3; index += 1) await tick(worker, store);
  assert.equal(store.builds.length, 3);

  store.now = Date.UTC(2026, 8, 26, 2, 5);
  for (let index = 0; index < 3; index += 1) await tick(worker, store);
  assert.equal(store.builds.length, 4);
  assert.equal(store.builds.at(-1)!.universe, 'sp600');
});

test('a pushed list is adopted once it has been stable for 15 minutes', async (context) => {
  silenceConsole(context);
  const store = new FakeBreadthStore(AFTERNOON);
  const built = members('S4', 400);
  const current = [...built.slice(1), 'NEWCO'];
  const other = [...built.slice(2), 'NEWCO', 'OTHERCO'];
  store.addBuilt('sp400', built);
  const worker = createWorker(store);

  // App pods with different cached lists alternate for 30 minutes: back to the built list, then
  // between two new ones. Every change restarts the wait, so nothing is built.
  const flips = [current, built, current, other, current, other];
  for (const list of flips) {
    store.push('sp400', list);
    for (let index = 0; index < 10; index += 1) await tick(worker, store);
  }
  assert.equal(store.builds.length, 0);

  // Every pod now holds the same list.
  store.push('sp400', current);
  const settledAt = store.now + 15 * MINUTE_MS;
  while (store.now < settledAt) {
    store.push('sp400', current);
    await tick(worker, store);
  }
  assert.equal(store.builds.length, 0, 'not before 15 minutes');
  store.push('sp400', current);
  await tick(worker, store);
  assert.equal(store.builds.length, 1);
  assert.deepEqual(store.builds[0]!.symbols, toBreadthMembership(current).symbols);

  for (let index = 0; index < 60; index += 1) {
    store.push('sp400', current);
    await tick(worker, store);
  }
  assert.equal(store.builds.length, 1, 'one rebuild for one change');
  assert.equal(store.universes.get('sp400')!.pendingSymbols, null);
});

test('a build adopts a pending list only when that list could schedule a build itself', async (context) => {
  silenceConsole(context);
  const pending = (symbols: string[], since: number): Partial<StoredBreadthUniverse> => ({
    pendingSymbols: symbols,
    pendingHash: toBreadthMembership(symbols).hash,
    pendingSince: since,
  });
  const assertBuiltFrom = (
    store: FakeBreadthStore,
    universe: BreadthUniverseId,
    symbols: string[],
    label: string,
  ): void => {
    const build = store.builds.at(-1)!;
    assert.equal(build.universe, universe, label);
    assert.deepEqual(build.symbols, symbols, label);
    assert.equal(build.symbolsHash, toBreadthMembership(symbols).hash, label);
    assert.deepEqual(store.universes.get(universe)!.symbols, symbols, label);
  };
  const night = Date.UTC(2026, 8, 25, 2, 30);

  // A weekly refresh at night and a kernel change by day, each a minute after a push: the list
  // may come from a pod with a stale cache, so both builds keep the built list and leave the
  // pushed one pending until it settles.
  const refreshed = new FakeBreadthStore(night);
  refreshed.addBuilt('sp400', members('S4', 400), {
    rebuiltAt: night - 8 * DAY_MS,
    ...pending(members('S4', 399), night - MINUTE_MS),
  });
  const refreshWorker = createWorker(refreshed);
  await refreshWorker.runOnce();
  assertBuiltFrom(refreshed, 'sp400', members('S4', 400), 'the night refresh');
  assert.deepEqual(refreshed.universes.get('sp400')!.pendingSymbols, members('S4', 399));
  refreshed.now = night + 15 * MINUTE_MS;
  await refreshWorker.runOnce();
  assertBuiltFrom(refreshed, 'sp400', members('S4', 399), 'the settled list');
  assert.equal(refreshed.universes.get('sp400')!.pendingSymbols, null);

  const kernelChanged = new FakeBreadthStore(AFTERNOON);
  kernelChanged.addBuilt('djia', members('DI', 30), {
    algorithm: 'exact-sum-v0:min0',
    ...pending(members('DI', 31), AFTERNOON - MINUTE_MS),
  });
  await createWorker(kernelChanged).runOnce();
  assertBuiltFrom(kernelChanged, 'djia', members('DI', 30), 'the kernel change');
  assert.deepEqual(kernelChanged.universes.get('djia')!.pendingSymbols, members('DI', 31));

  // A first build has no list worth keeping, so it takes the newest.
  const first = new FakeBreadthStore(AFTERNOON);
  first.push('djta', members('DT', 20));
  first.now += MINUTE_MS;
  first.push('djta', members('DT', 21));
  await createWorker(first).runOnce();
  assertBuiltFrom(first, 'djta', members('DT', 21), 'the first build');

  // All US stocks adopt a settled list only in the night window, and an unsettled one not even
  // there.
  const market = new FakeBreadthStore(AFTERNOON);
  market.addBuilt('us-stocks', members('MM', 40), {
    algorithm: 'exact-sum-v0:min125',
    ...pending(members('MM', 41), AFTERNOON - HOUR_MS),
  });
  const marketWorker = createWorker(market);
  await marketWorker.runOnce();
  assertBuiltFrom(market, 'us-stocks', members('MM', 40), 'a kernel change by day');
  market.now = night;
  await marketWorker.runOnce();
  assertBuiltFrom(market, 'us-stocks', members('MM', 41), 'the night build');
  market.universes.get('us-stocks')!.rebuiltAt = night - 8 * DAY_MS;
  market.now = night + DAY_MS - MINUTE_MS;
  market.push('us-stocks', members('MM', 42));
  market.now += MINUTE_MS;
  await marketWorker.runOnce();
  assertBuiltFrom(market, 'us-stocks', members('MM', 41), 'a list pushed a minute before');
  assert.deepEqual(market.universes.get('us-stocks')!.pendingSymbols, members('MM', 42));
  assert.equal(market.builds.length, 3);
});

test('tail passes are spaced at least five minutes apart and start at the earliest change', async (context) => {
  silenceConsole(context);
  const store = new FakeBreadthStore(AFTERNOON);
  store.addBuilt('djca', members('DC', 65));
  const worker = createWorker(store);

  for (let index = 0; index < 24; index += 1) {
    // A candle lands on every tick; the first one of each wait is the earliest.
    store.marks.set('DC0003', SESSION_TIME + index * MINUTE_MS);
    await tick(worker, store);
  }

  assert.equal(store.tails.length, 3);
  for (let index = 1; index < store.tails.length; index += 1) {
    const gap = store.tails[index]!.writtenAt - store.tails[index - 1]!.writtenAt;
    assert.ok(gap >= 5 * MINUTE_MS, `tail passes ${gap} ms apart`);
  }
  assert.equal(store.tails[0]!.fromTime, SESSION_TIME);
  assert.equal(store.tails[1]!.fromTime, SESSION_TIME + MINUTE_MS);
  assert.ok(store.tails.every((tail) => !tail.historyChange));
  assert.deepEqual(
    store.reads.map((read) => read.symbols.length),
    [65, 65, 65],
  );
  assert.equal(store.builds.length, 0);
});

test('a tail pass stops at the horizon and leaves older sessions to a night build', async (context) => {
  silenceConsole(context);
  const store = new FakeBreadthStore(AFTERNOON);
  store.addBuilt('russell2000', members('RT', 600));
  store.marks.set('RT0100', AFTERNOON - 60 * DAY_MS);
  const worker = createWorker(store);

  await tick(worker, store);

  const [tail] = store.tails;
  assert.equal(tail!.fromTime, AFTERNOON - 45 * DAY_MS);
  assert.equal(tail!.historyChange, true);
  assert.deepEqual(
    store.reads.map((read) => read.symbols.length),
    [250, 250, 100],
  );
  assert.deepEqual(store.sleeps, [], 'tail passes are not paced');
  assert.equal(store.universes.get('russell2000')!.historyChanges, 1);
  assert.equal(store.builds.length, 0);

  store.now = Date.UTC(2026, 8, 25, 2, 15);
  await tick(worker, store);
  assert.equal(store.builds.length, 1);
  assert.equal(store.universes.get('russell2000')!.historyChangesBuilt, 1);
});

test('a failed build backs its universe off for five minutes', async (context) => {
  silenceConsole(context);
  const store = new FakeBreadthStore(AFTERNOON);
  store.push('djia', members('DI', 30));
  store.push('sp500', members('S5', 500));
  store.failingSymbols.add('DI0027');
  const worker = createWorker(store);

  await worker.runOnce();
  const failedAt = store.now;
  assert.equal(store.builds.length, 0);
  assert.equal(store.reads.length, 2, 'the chunk with the failing member ended the build');

  store.now = failedAt + TICK_MS;
  await worker.runOnce();
  assert.deepEqual(
    store.builds.map((build) => build.universe),
    ['sp500'],
  );

  store.now = failedAt + BREADTH_FAILURE_BACKOFF_MS - 1;
  store.failingSymbols.clear();
  await worker.runOnce();
  assert.equal(store.builds.length, 1, 'still backed off');

  store.now = failedAt + BREADTH_FAILURE_BACKOFF_MS;
  await worker.runOnce();
  assert.deepEqual(
    store.builds.map((build) => build.universe),
    ['sp500', 'djia'],
  );
});

test('a lost lease abandons the build before it writes and does not back the universe off', async (context) => {
  silenceConsole(context);
  const store = new FakeBreadthStore(AFTERNOON);
  store.push('sp600', members('S6', 60));
  const worker = createWorker(store);

  // One renewal for taking the marks; the renewal after the first chunk fails.
  store.renewalsLeft = 1;
  await worker.runOnce();
  assert.equal(store.reads.length, 1);
  assert.equal(store.builds.length, 0);
  assert.equal(store.universes.get('sp600')!.rebuiltAt, null);

  // The fenced commit fails the same way after every chunk was read.
  store.renewalsLeft = 3;
  await worker.runOnce();
  assert.equal(store.reads.length, 4);
  assert.equal(store.builds.length, 0);

  store.renewalsLeft = Number.POSITIVE_INFINITY;
  await worker.runOnce();
  assert.equal(store.builds.length, 1);
});

/** Holds the first kernel read open until the test releases it. */
const holdFirstRead = (store: FakeBreadthStore) => {
  let releaseRead: () => void = () => {};
  const firstRead = new Promise<void>((resolveFirstRead) => {
    store.onRead = () => {
      resolveFirstRead();
      store.onRead = null;
      return new Promise<void>((resolve) => {
        releaseRead = resolve;
      });
    };
  });
  return { firstRead, release: () => releaseRead() };
};

test('stop() ends a build between chunks without writing', async (context) => {
  silenceConsole(context);
  const store = new FakeBreadthStore(AFTERNOON);
  store.push('russell1000', members('RI', 100));
  const read = holdFirstRead(store);
  const worker = createWorker(store);

  worker.start();
  worker.start();
  await read.firstRead;
  const stopping = worker.stop();
  read.release();
  await stopping;

  assert.equal(store.reads.length, 1);
  assert.equal(store.builds.length, 0);
  assert.deepEqual(store.sleeps, []);
  await worker.stop();
});

test('stop() ends a tail pass between chunks without writing', async (context) => {
  silenceConsole(context);
  const store = new FakeBreadthStore(AFTERNOON);
  store.addBuilt('russell3000', members('RA', 600));
  store.marks.set('RA0001', SESSION_TIME);
  const read = holdFirstRead(store);
  const worker = createWorker(store);

  worker.start();
  await read.firstRead;
  const stopping = worker.stop();
  read.release();
  await stopping;

  assert.equal(store.reads.length, 1);
  assert.equal(store.tails.length, 0);
  // The claim stays for the next worker.
  assert.equal(store.universes.get('russell3000')!.claimedFrom, SESSION_TIME);
});

test('the VM compose file forwards every breadth setting, and an empty one keeps its default', () => {
  const settings = [
    ...new Set(
      readFileSync(new URL('../src/config.ts', import.meta.url), 'utf8').match(
        /\bBREADTH_[A-Z_]+\b/g,
      ),
    ),
  ];
  assert.ok(settings.includes('BREADTH_WORKER_ENABLED'));
  // The container sees only what the environment block lists; the env file only interpolates.
  const compose = readFileSync(new URL('../docker-compose.yml', import.meta.url), 'utf8');
  for (const name of settings) {
    assert.ok(compose.includes(`      ${name}: '\${${name}:-}'\n`), `${name} is forwarded`);
  }

  // An unset variable reaches the container as an empty string, which config.ts reads as unset.
  const loadConfig = (breadthValue: string | null): Record<string, unknown> => {
    const env: NodeJS.ProcessEnv = { ...process.env, BACKTEST_WORKER_ENABLED: '0' };
    for (const name of settings) {
      if (breadthValue === null) delete env[name];
      else env[name] = breadthValue;
    }
    const result = spawnSync(
      process.execPath,
      [
        '--experimental-strip-types',
        '--no-warnings',
        '--input-type=module',
        '-e',
        `import { config } from ${JSON.stringify(new URL('../src/config.ts', import.meta.url).href)};
         console.log(JSON.stringify(config));`,
      ],
      { encoding: 'utf8', timeout: 10_000, env },
    );
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout) as Record<string, unknown>;
  };
  const unset = loadConfig(null);
  assert.equal(unset.breadthWorkerEnabled, false, 'it follows BACKTEST_WORKER_ENABLED');
  assert.deepEqual(loadConfig(''), unset);
});
