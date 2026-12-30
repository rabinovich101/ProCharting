import assert from 'node:assert/strict';
import { setImmediate as nextTurn, setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { getChartLayoutStorageKey } from '../features/chart/lib/chart-layout-storage.ts';
import { ChartLayoutController } from '../features/chart/services/chart-layout-controller.ts';
import type {
  ChartLayoutPersistenceOptions,
  ChartLayoutPersistenceState,
} from '../features/chart/types/chart-layout-persistence.ts';
import type { ChartLayoutIdentity, ChartLayoutSyncRow } from '../lib/chartLayoutSync.ts';

interface TestLayout extends ChartLayoutIdentity {
  selectedLayoutId: string;
  panes: unknown[];
  indicators: unknown[];
}

interface RecordedRequest {
  method: string;
  url: URL;
  body: unknown;
}

const createLayout = (id: string, updatedAt = 2_000): TestLayout => ({
  id,
  name: `Layout ${id}`,
  createdAt: 1_000,
  updatedAt,
  selectedLayoutId: 'single',
  panes: [],
  indicators: [],
});

const createRow = (layout: TestLayout, active = true): ChartLayoutSyncRow => ({
  client_id: layout.id,
  name: layout.name,
  snapshot: layout,
  schema_version: 3,
  is_autosave: active,
  deleted_at: null,
});

const deferred = <Value,>() => {
  let resolve = (_value: Value): void => {
    throw new Error('Deferred promise was not initialized');
  };
  const promise = new Promise<Value>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
};

const isTombstone = (request: RecordedRequest): boolean =>
  request.method === 'PATCH' &&
  typeof request.body === 'object' &&
  request.body !== null &&
  'deleted_at' in request.body;

const waitForState = (
  controller: ChartLayoutController<TestLayout>,
  predicate: (state: ChartLayoutPersistenceState<TestLayout>) => boolean,
): Promise<void> => {
  if (predicate(controller.getSnapshot())) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = controller.subscribe(() => {
      if (!predicate(controller.getSnapshot())) return;
      unsubscribe();
      resolve();
    });
  });
};

const createHarness = (
  context: TestContext,
  respond: (request: RecordedRequest) => Response | Promise<Response>,
  options: Partial<
    Pick<
      ChartLayoutPersistenceOptions<TestLayout>,
      'userId' | 'migrate' | 'migrateLegacy' | 'restore'
    >
  > = {},
) => {
  const requests: RecordedRequest[] = [];
  const storage = new Map<string, string>();
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string): string | null => storage.get(key) ?? null,
        setItem: (key: string, value: string): void => {
          storage.set(key, value);
        },
      },
    },
  });
  let currentUser = true;
  const client = createClient('https://layout-controller.test', 'test-publishable-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        const body = await request.text();
        const recorded: RecordedRequest = {
          method: request.method,
          url: new URL(request.url),
          body: body ? JSON.parse(body) : null,
        };
        requests.push(recorded);
        return respond(recorded);
      },
    },
  });
  const controller = new ChartLayoutController<TestLayout>({
    userId: 'account-a',
    client,
    isCurrentUser: () => currentUser,
    createDefault: () => createLayout('placeholder'),
    migrate: (layouts) => layouts,
    migrateLegacy: (layouts) => layouts,
    needsMigration: () => false,
    restore: () => {},
    limit: 12,
    ...options,
  });
  context.after(() => {
    controller.stop();
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  return {
    controller,
    requests,
    storage,
    invalidateUser: (): void => {
      currentUser = false;
    },
  };
};

test(
  'deletion waits for an in-flight upsert so the saved row cannot outlive its tombstone',
  { timeout: 5_000 },
  async (context) => {
    const saved = createLayout('saved');
    const upsertStarted = deferred<void>();
    const finishUpsert = deferred<Response>();
    const events: string[] = [];
    const { controller, requests } = createHarness(context, async (request) => {
      if (request.method === 'GET') return Response.json([createRow(saved)]);
      if (request.method === 'POST') {
        events.push('upsert-started');
        upsertStarted.resolve();
        const response = await finishUpsert.promise;
        events.push('upsert-finished');
        return response;
      }
      if (isTombstone(request)) events.push('tombstone');
      return new Response(null, { status: 204 });
    });
    controller.start();
    await waitForState(controller, (state) => state.ready);
    controller.replaceLayouts([{ ...saved, updatedAt: 3_000 }]);
    await upsertStarted.promise;

    const deletion = controller.removeLayout(saved.id);
    await nextTurn();
    assert.equal(requests.some(isTombstone), false);
    assert.equal(controller.getSnapshot().layouts[0]?.id, saved.id);

    finishUpsert.resolve(new Response(null, { status: 201 }));
    await deletion;
    assert.deepEqual(events, ['upsert-started', 'upsert-finished', 'tombstone']);
    assert.deepEqual(controller.getSnapshot().layouts, []);
    assert.equal(controller.getSnapshot().activeId, null);
    const tombstone = requests.find(isTombstone);
    assert.equal(tombstone?.url.searchParams.get('user_id'), 'eq.account-a');
    assert.equal(tombstone?.url.searchParams.get('client_id'), 'eq.saved');
  },
);

test(
  'account invalidation while clearing the active marker prevents the subsequent upsert',
  { timeout: 5_000 },
  async (context) => {
    const active = createLayout('active');
    const next = createLayout('next');
    const markerStarted = deferred<void>();
    const finishMarker = deferred<Response>();
    const { controller, requests, invalidateUser } = createHarness(context, (request) => {
      if (request.method === 'GET')
        return Response.json([createRow(active), createRow(next, false)]);
      if (request.method === 'PATCH') {
        markerStarted.resolve();
        return finishMarker.promise;
      }
      return new Response(null, { status: 201 });
    });
    controller.start();
    await waitForState(controller, (state) => state.ready);
    controller.setActiveId(next.id);
    await markerStarted.promise;
    invalidateUser();
    finishMarker.resolve(new Response(null, { status: 204 }));
    await nextTurn();
    await nextTurn();
    assert.equal(requests.filter((request) => request.method === 'POST').length, 0);
    assert.equal(requests.filter((request) => request.method === 'PATCH').length, 1);
    assert.ok(
      requests.every((request) => request.url.searchParams.get('user_id') === 'eq.account-a'),
    );
  },
);

test(
  'failed deletion keeps the visible row and can be retried with another delete',
  { timeout: 5_000 },
  async (context) => {
    const saved = createLayout('saved');
    let deleteAttempts = 0;
    const { controller } = createHarness(context, (request) => {
      if (request.method === 'GET') return Response.json([createRow(saved)]);
      if (isTombstone(request) && ++deleteAttempts === 1) {
        return Response.json({ code: '42501', message: 'Permission denied' }, { status: 403 });
      }
      return new Response(null, { status: 204 });
    });
    controller.start();
    await waitForState(controller, (state) => state.ready);
    await controller.removeLayout(saved.id);
    assert.deepEqual(controller.getSnapshot().layouts, [saved]);
    assert.equal(controller.getSnapshot().activeId, saved.id);
    assert.match(controller.getSnapshot().status, /could not delete.+try again/i);

    await controller.removeLayout(saved.id);
    assert.equal(deleteAttempts, 2);
    assert.deepEqual(controller.getSnapshot().layouts, []);
    assert.equal(controller.getSnapshot().status, '');
  },
);

test(
  'edits made during hydration upload only after the account read completes',
  { timeout: 5_000 },
  async (context) => {
    const readStarted = deferred<void>();
    const finishRead = deferred<Response>();
    const upsert = deferred<RecordedRequest>();
    const { controller, requests } = createHarness(context, (request) => {
      if (request.method === 'GET') {
        readStarted.resolve();
        return finishRead.promise;
      }
      if (request.method === 'POST') upsert.resolve(request);
      return new Response(null, { status: 204 });
    });
    controller.start();
    await readStarted.promise;
    const edited = createLayout('intentional-edit', 4_000);
    controller.replaceLayouts([edited]);
    controller.setActiveId(edited.id);
    await delay(900);
    assert.equal(controller.getSnapshot().ready, false);
    assert.deepEqual(
      requests.map((request) => request.method),
      ['GET'],
    );

    finishRead.resolve(Response.json([createRow(createLayout('remote'))]));
    await waitForState(controller, (state) => state.ready);
    const uploaded = await upsert.promise;
    assert.ok(Array.isArray(uploaded.body));
    assert.deepEqual(
      uploaded.body.map((row) => row.client_id),
      [edited.id],
    );
    assert.equal(controller.getSnapshot().activeId, edited.id);
    assert.equal(
      controller.getSnapshot().layouts.some((layout) => layout.id === 'placeholder'),
      false,
    );
  },
);

test(
  'a failed hydration stays closed to uploads until an explicit retry succeeds',
  { timeout: 5_000 },
  async (context) => {
    let reads = 0;
    const upsert = deferred<RecordedRequest>();
    const { controller, requests } = createHarness(context, (request) => {
      if (request.method === 'GET') {
        reads += 1;
        return reads === 1
          ? Response.json({ code: '42501', message: 'Read denied' }, { status: 403 })
          : Response.json([createRow(createLayout('remote'))]);
      }
      if (request.method === 'POST') upsert.resolve(request);
      return new Response(null, { status: 204 });
    });
    controller.start();
    await waitForState(controller, (state) => state.canRetry);
    assert.equal(controller.getSnapshot().ready, false);
    assert.match(controller.getSnapshot().status, /could not load account layouts/i);
    const edited = createLayout('intentional-edit', 4_000);
    controller.replaceLayouts([edited]);
    controller.setActiveId(edited.id);
    await delay(900);
    assert.equal(reads, 1);
    assert.deepEqual(
      requests.map((request) => request.method),
      ['GET'],
    );

    controller.retry();
    await waitForState(controller, (state) => state.ready);
    const uploaded = await upsert.promise;
    assert.equal(reads, 2);
    assert.ok(Array.isArray(uploaded.body));
    assert.deepEqual(
      uploaded.body.map((row) => row.client_id),
      [edited.id],
    );
    assert.equal(controller.getSnapshot().canRetry, false);
  },
);

for (const saved of [null, createLayout('saved')]) {
  test(
    saved
      ? 'the restore after the account read is marked as one the user did not ask for'
      : 'an account without layouts keeps the default it has already restored',
    { timeout: 5_000 },
    async (context) => {
      const restored: Array<[string, boolean]> = [];
      const { controller } = createHarness(
        context,
        (request) =>
          request.method === 'GET'
            ? Response.json(saved ? [createRow(saved)] : [])
            : new Response(null, { status: 204 }),
        { restore: (layout, accountRead = false) => restored.push([layout.id, accountRead]) },
      );
      controller.start();
      await waitForState(controller, (state) => state.ready);
      await nextTurn();
      assert.deepEqual(restored, [['placeholder', false], ...(saved ? [[saved.id, true]] : [])]);
      assert.equal(controller.getSnapshot().activeId, saved?.id ?? 'placeholder');
    },
  );
}

for (const failure of ['migration', 'restoration'] as const) {
  test(
    `a cached account ${failure} failure preserves its bytes until cloud hydration replaces the fallback`,
    { timeout: 5_000 },
    async (context) => {
      const readStarted = deferred<void>();
      const finishRead = deferred<Response>();
      const restored: string[] = [];
      let reads = 0;
      const corrupted = { ...createLayout('cached'), panes: [null] };
      const original = JSON.stringify({ layouts: [corrupted], activeId: corrupted.id });
      const key = getChartLayoutStorageKey('account-a');
      const { controller, requests, storage } = createHarness(
        context,
        (request) => {
          if (request.method === 'GET') {
            reads += 1;
            readStarted.resolve();
            return reads === 1
              ? finishRead.promise
              : Response.json([createRow(createLayout('cloud-existing'))]);
          }
          return new Response(null, { status: 204 });
        },
        {
          migrate: (layouts) => {
            if (failure === 'migration' && layouts.some((layout) => layout.panes.includes(null))) {
              throw new Error('A cached pane cannot be migrated');
            }
            return layouts;
          },
          restore: (layout) => {
            if (failure === 'restoration' && layout.panes.includes(null)) {
              throw new Error('A cached pane cannot be restored');
            }
            restored.push(layout.id);
          },
        },
      );
      storage.set(key, original);

      assert.doesNotThrow(() => controller.start());
      await readStarted.promise;
      assert.equal(controller.getSnapshot().ready, false);
      assert.deepEqual(
        controller.getSnapshot().layouts.map((layout) => layout.id),
        ['placeholder'],
      );
      assert.deepEqual(restored, ['placeholder']);
      assert.equal(storage.get(key), original);
      await delay(900);
      assert.deepEqual(
        requests.map((request) => request.method),
        ['GET'],
      );
      assert.equal(storage.get(key), original);

      finishRead.resolve(Response.json({ message: 'Read denied' }, { status: 403 }));
      await waitForState(controller, (state) => state.canRetry);
      assert.equal(controller.getSnapshot().ready, false);
      assert.equal(storage.get(key), original);
      controller.retry();
      await waitForState(controller, (state) => state.ready);
      assert.deepEqual(
        controller.getSnapshot().layouts.map((layout) => layout.id),
        ['cloud-existing'],
      );
      assert.equal(restored.at(-1), 'cloud-existing');
      assert.notEqual(storage.get(key), original);
      await delay(900);
      assert.deepEqual(
        requests.map((request) => request.method),
        ['GET', 'GET'],
      );
    },
  );
}

for (const cache of ['guest', 'legacy'] as const) {
  test(`a malformed ${cache} cache falls back without replacing its original bytes`, async (context) => {
    const restored: string[] = [];
    const corrupted = { ...createLayout('cached'), panes: [null] };
    const key = cache === 'guest' ? getChartLayoutStorageKey(null) : 'procharting.chartLayouts';
    const original = JSON.stringify(
      cache === 'guest' ? { layouts: [corrupted], activeId: corrupted.id } : [corrupted],
    );
    const { controller, requests, storage } = createHarness(context, () => Response.json([]), {
      userId: null,
      migrate: (layouts) => {
        if (layouts.some((layout) => layout.panes.includes(null))) {
          throw new Error('A cached guest pane cannot be migrated');
        }
        return layouts;
      },
      restore: (layout) => {
        if (layout.panes.includes(null)) throw new Error('A cached legacy pane cannot be restored');
        restored.push(layout.id);
      },
    });
    storage.set(key, original);
    if (cache === 'legacy') storage.set('procharting.activeChartLayoutId', corrupted.id);

    assert.doesNotThrow(() => controller.start());
    assert.equal(controller.getSnapshot().ready, true);
    assert.deepEqual(
      controller.getSnapshot().layouts.map((layout) => layout.id),
      ['placeholder'],
    );
    assert.deepEqual(restored, ['placeholder']);
    assert.equal(storage.get(key), original);
    if (cache === 'legacy')
      assert.equal(storage.get('procharting.activeChartLayoutId'), corrupted.id);
    await nextTurn();
    assert.equal(requests.length, 0);
  });
}

for (const failure of ['migration', 'restoration', 'rollback'] as const) {
  test(
    `a legacy import ${failure} failure cannot change or upload account layouts`,
    { timeout: 5_000 },
    async (context) => {
      const current = createLayout('account-current');
      const other = createLayout('account-other');
      const corrupted = { ...createLayout('legacy'), panes: [null] };
      const legacyBytes = JSON.stringify([corrupted]);
      let controller: ChartLayoutController<TestLayout> | null = null;
      let importing = false;
      const harness = createHarness(
        context,
        (request) =>
          request.method === 'GET'
            ? Response.json([createRow(current), createRow(other, false)])
            : new Response(null, { status: 204 }),
        {
          migrateLegacy: (layouts) => {
            if (failure === 'migration') throw new Error('Malformed legacy pane');
            return layouts;
          },
          restore: (layout) => {
            controller?.setActiveId(layout.id);
            if (layout.panes.includes(null)) throw new Error('Malformed imported pane');
            if (failure === 'rollback' && importing) throw new Error('View rollback failed');
          },
        },
      );
      controller = harness.controller;
      harness.storage.set('procharting.chartLayouts', legacyBytes);
      harness.storage.set('procharting.activeChartLayoutId', corrupted.id);
      controller.start();
      await waitForState(controller, (state) => state.ready);
      const previous = controller.getSnapshot();
      const accountKey = getChartLayoutStorageKey('account-a');
      const accountBytes = harness.storage.get(accountKey);

      importing = true;
      assert.doesNotThrow(() => controller?.importLegacy());
      importing = false;
      assert.deepEqual(controller.getSnapshot().layouts, previous.layouts);
      assert.equal(controller.getSnapshot().activeId, current.id);
      assert.equal(
        controller.getSnapshot().status,
        'Could not import browser layouts. Please try again.',
      );
      assert.equal(controller.getSnapshot().canRetry, false);
      assert.equal(controller.getSnapshot().canImport, true);
      assert.equal(harness.storage.get(accountKey), accountBytes);
      assert.equal(harness.storage.get('procharting.chartLayouts'), legacyBytes);
      assert.equal(harness.storage.get('procharting.activeChartLayoutId'), corrupted.id);
      await delay(900);
      assert.deepEqual(
        harness.requests.map((request) => request.method),
        ['GET'],
      );

      controller.setActiveId(other.id);
      assert.equal(controller.getSnapshot().activeId, other.id);
    },
  );
}
