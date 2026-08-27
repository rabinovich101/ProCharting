import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import {
  ScannerWorkerLeader,
  type AdvisoryLockClient,
} from '../src/leader-lock.ts';

type QueryResult = { rows: Array<Record<string, unknown>> };

const deferred = <T>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

const waitFor = async (condition: () => boolean): Promise<void> => {
  const deadline = Date.now() + 1_000;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for leader-lock test state.');
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
};

class FakeClient extends EventEmitter {
  readonly releases: boolean[] = [];
  private readonly queryImpl: (text: string, values?: unknown[]) => Promise<QueryResult>;
  private readonly releaseImpl?: (destroy: boolean) => void;

  constructor(
    queryImpl: (text: string, values?: unknown[]) => Promise<QueryResult>,
    releaseImpl?: (destroy: boolean) => void,
  ) {
    super();
    this.queryImpl = queryImpl;
    this.releaseImpl = releaseImpl;
  }

  query(text: string, values?: unknown[]): Promise<QueryResult> {
    return this.queryImpl(text, values);
  }

  release(destroy = false): void {
    this.releases.push(destroy);
    this.releaseImpl?.(destroy);
  }
}

const asAdvisoryClient = (client: FakeClient): AdvisoryLockClient =>
  client as unknown as AdvisoryLockClient;

test('a duplicate scanner worker waits for the session lock and takes over after release', async () => {
  const events: string[] = [];
  const secondGrant = deferred<QueryResult>();
  const firstClient = new FakeClient(async (text) => {
    if (text.includes('pg_advisory_unlock')) {
      events.push('unlock:first');
      secondGrant.resolve({ rows: [] });
      return { rows: [{ unlocked: true }] };
    }
    events.push('lock:first');
    return { rows: [] };
  });
  const secondClient = new FakeClient(async (text) => {
    if (text.includes('pg_advisory_unlock')) {
      events.push('unlock:second');
      return { rows: [{ unlocked: true }] };
    }
    events.push('lock:second');
    return secondGrant.promise;
  });

  const first = new ScannerWorkerLeader({
    connect: async () => asAdvisoryClient(firstClient),
    onLeadershipStart: () => {
      events.push('start:first');
    },
    onLeadershipEnd: () => {
      events.push('stop:first');
    },
  });
  const second = new ScannerWorkerLeader({
    connect: async () => asAdvisoryClient(secondClient),
    onLeadershipStart: () => {
      events.push('start:second');
    },
    onLeadershipEnd: () => {
      events.push('stop:second');
    },
  });

  const firstRun = first.start();
  await waitFor(() => events.includes('start:first'));
  const secondRun = second.start();
  await waitFor(() => events.includes('lock:second'));
  assert.equal(events.includes('start:second'), false);

  await first.stop();
  await firstRun;
  await waitFor(() => events.includes('start:second'));
  assert.ok(events.indexOf('stop:first') < events.indexOf('unlock:first'));
  assert.ok(events.indexOf('unlock:first') < events.indexOf('start:second'));

  await second.stop();
  await secondRun;
  assert.deepEqual(firstClient.releases, [false]);
  assert.deepEqual(secondClient.releases, [false]);
});

test('shutdown destroys a session still blocked on advisory-lock acquisition', async () => {
  const pending = deferred<QueryResult>();
  let leadershipStarted = false;
  const client = new FakeClient(
    async () => pending.promise,
    (destroy) => {
      if (destroy) pending.reject(new Error('connection destroyed'));
    },
  );
  const leader = new ScannerWorkerLeader({
    connect: async () => asAdvisoryClient(client),
    onLeadershipStart: () => {
      leadershipStarted = true;
    },
    onLeadershipEnd: () => {},
  });

  const running = leader.start();
  await waitFor(() => client.listenerCount('error') === 1);
  await leader.stop();
  await running;
  assert.equal(leadershipStarted, false);
  assert.deepEqual(client.releases, [true]);
});

test('loss of the lock session stops workers and fails leadership nonzero upstream', async () => {
  const events: string[] = [];
  const client = new FakeClient(async (text) => {
    if (text.includes('pg_advisory_unlock')) {
      events.push('unexpected-unlock');
      return { rows: [{ unlocked: true }] };
    }
    return { rows: [] };
  });
  const leader = new ScannerWorkerLeader({
    connect: async () => asAdvisoryClient(client),
    onLeadershipStart: () => {
      events.push('start');
    },
    onLeadershipEnd: () => {
      events.push('stop');
    },
  });

  const running = leader.start();
  await waitFor(() => events.includes('start'));
  client.emit('error', new Error('leader connection lost'));
  await assert.rejects(running, /leader connection lost/);
  assert.deepEqual(events, ['start', 'stop']);
  assert.deepEqual(client.releases, [true]);
});

test('a failed same-session heartbeat stops workers and fails leadership', async () => {
  const events: string[] = [];
  const client = new FakeClient(
    async (text) => {
      if (text === 'select 1') {
        events.push('heartbeat');
        throw new Error('probe failed');
      }
      if (text.includes('pg_advisory_unlock')) {
        events.push('unexpected-unlock');
        return { rows: [{ unlocked: true }] };
      }
      return { rows: [] };
    },
    (destroy) => events.push(`release:${destroy}`),
  );
  const leader = new ScannerWorkerLeader({
    connect: async () => asAdvisoryClient(client),
    heartbeatIntervalMs: 1,
    heartbeatTimeoutMs: 100,
    onLeadershipStart: () => {
      events.push('start');
    },
    onLeadershipEnd: () => {
      events.push('stop');
    },
  });

  await assert.rejects(leader.start(), /heartbeat failed: probe failed/);
  assert.deepEqual(events, ['start', 'heartbeat', 'stop', 'release:true']);
  assert.deepEqual(client.releases, [true]);
});

test('a timed-out same-session heartbeat destroys the lock session and fails leadership', async () => {
  const events: string[] = [];
  const pendingHeartbeat = deferred<QueryResult>();
  const client = new FakeClient(
    async (text) => {
      if (text === 'select 1') {
        events.push('heartbeat');
        return pendingHeartbeat.promise;
      }
      if (text.includes('pg_advisory_unlock')) {
        events.push('unexpected-unlock');
        return { rows: [{ unlocked: true }] };
      }
      return { rows: [] };
    },
    (destroy) => {
      events.push(`release:${destroy}`);
      if (destroy) pendingHeartbeat.reject(new Error('connection destroyed'));
    },
  );
  const leader = new ScannerWorkerLeader({
    connect: async () => asAdvisoryClient(client),
    heartbeatIntervalMs: 1,
    heartbeatTimeoutMs: 20,
    onLeadershipStart: () => {
      events.push('start');
    },
    onLeadershipEnd: () => {
      events.push('stop');
    },
  });

  await assert.rejects(leader.start(), /heartbeat timed out after 20ms/);
  assert.deepEqual(events, ['start', 'heartbeat', 'stop', 'release:true']);
  assert.deepEqual(client.releases, [true]);
});

test('shutdown cancels an in-flight heartbeat without reporting a leadership failure', async () => {
  const events: string[] = [];
  const pendingHeartbeat = deferred<QueryResult>();
  const client = new FakeClient(
    async (text) => {
      if (text === 'select 1') {
        events.push('heartbeat');
        return pendingHeartbeat.promise;
      }
      if (text.includes('pg_advisory_unlock')) {
        events.push('unexpected-unlock');
        return { rows: [{ unlocked: true }] };
      }
      return { rows: [] };
    },
    (destroy) => {
      events.push(`release:${destroy}`);
      if (destroy) pendingHeartbeat.reject(new Error('connection destroyed'));
    },
  );
  const leader = new ScannerWorkerLeader({
    connect: async () => asAdvisoryClient(client),
    heartbeatIntervalMs: 1,
    heartbeatTimeoutMs: 1_000,
    onLeadershipStart: () => {
      events.push('start');
    },
    onLeadershipEnd: () => {
      events.push('stop');
    },
  });

  const running = leader.start();
  await waitFor(() => events.includes('heartbeat'));
  await leader.stop();
  await running;
  assert.deepEqual(events, ['start', 'heartbeat', 'stop', 'release:true']);
  assert.deepEqual(client.releases, [true]);
});
