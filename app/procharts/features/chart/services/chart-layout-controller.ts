import {
  fromChartLayoutRow,
  mergeChartLayouts,
  readChartLayoutTombstones,
  selectChartLayoutsToPush,
  toChartLayoutRow,
  type ChartLayoutIdentity,
  type ChartLayoutSyncRow,
} from '../../../lib/chartLayoutSync';
import {
  readChartLayoutStorage,
  readLegacyChartLayouts,
  writeChartLayoutStorage,
} from '../lib/chart-layout-storage';
import { writeChartLayoutPresentation } from '../lib/chart-layout-presentation';
import type {
  ChartLayoutPersistenceOptions,
  ChartLayoutPersistenceState,
} from '../types/chart-layout-persistence';

const LOAD_ERROR = 'Could not load account layouts. Please try again.';
const SAVE_ERROR = 'Could not save account layouts. Please try again.';
const DELETE_ERROR = 'Could not delete layout. Please try again.';
const IMPORT_ERROR = 'Could not import browser layouts. Please try again.';

/** Owns one account's lifecycle; queued requests can never adopt another owner. */
export class ChartLayoutController<Layout extends ChartLayoutIdentity> {
  private state: ChartLayoutPersistenceState<Layout>;
  private readonly listeners = new Set<() => void>();
  private readonly pushed = new Map<string, number>();
  private pushedActiveId: string | null = null;
  private activeRevision = 0;
  private previewingImport = false;
  private seed: Layout[] | null = null;
  private hadStorage = false;
  private stopped = true;
  private abort = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly options: ChartLayoutPersistenceOptions<Layout>) {
    const initial = options.createDefault();
    this.state = {
      layouts: [initial],
      activeId: initial.id,
      ready: false,
      status: '',
      canRetry: false,
      canImport: false,
    };
  }

  getSnapshot = (): ChartLayoutPersistenceState<Layout> => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private isCurrent = (): boolean => !this.stopped && this.options.isCurrentUser();

  private publish(patch: Partial<ChartLayoutPersistenceState<Layout>>): void {
    if (!this.isCurrent()) return;
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  private persist(): void {
    if (!this.isCurrent()) return;
    const { layouts, activeId } = this.state;
    if (this.state.ready) {
      const active = layouts.find((layout) => layout.id === activeId);
      if (active) writeChartLayoutPresentation(active);
    }
    if (!writeChartLayoutStorage(this.options.userId, { layouts, activeId })) {
      this.publish({ status: 'Could not save layouts in this browser.' });
    }
  }

  start = (): void => {
    this.stopped = false;
    this.abort = new AbortController();
    this.pushed.clear();
    this.pushedActiveId = null;
    this.activeRevision = 0;
    const { userId, migrate, createDefault } = this.options;
    const scoped = readChartLayoutStorage<Layout>(userId);
    const legacy = userId === null && !scoped ? readLegacyChartLayouts<Layout>() : null;
    const stored = scoped ?? legacy;
    try {
      this.hadStorage = stored !== null;
      const layouts = stored
        ? legacy
          ? this.options.migrateLegacy(stored.layouts)
          : migrate(stored.layouts)
        : [createDefault()];
      this.seed = stored ? null : layouts;
      const activeId = stored?.activeId ?? layouts[0]?.id ?? null;
      this.publish({ layouts, activeId, ready: userId === null, status: '', canRetry: false });
      this.options.restore(layouts.find((layout) => layout.id === activeId) ?? createDefault());
      if (userId === null) this.persist();
    } catch {
      const fallback = createDefault();
      this.hadStorage = false;
      this.seed = [fallback];
      this.publish({
        layouts: this.seed,
        activeId: fallback.id,
        ready: userId === null,
        status: '',
        canRetry: false,
        canImport: false,
      });
      this.options.restore(fallback);
      // Keep unreadable cache bytes intact; only a successful account pull may replace them.
    }
    if (userId !== null) void this.enqueue(() => this.hydrate());
  };

  stop = (): void => {
    this.stopped = true;
    this.abort.abort();
    clearTimeout(this.timer);
  };

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const signal = this.abort.signal;
    const next = this.queue.then(async () => {
      if (!signal.aborted && this.isCurrent()) await operation();
    });
    this.queue = next.catch(() => undefined);
    return this.queue;
  }

  private async hydrate(): Promise<void> {
    const { client, userId, limit } = this.options;
    const signal = this.abort.signal;
    if (!client || !userId || !this.isCurrent()) return;
    this.publish({ ready: false, status: '', canRetry: false });
    try {
      const { data, error } = await client
        .from('chart_layouts')
        .select('client_id, name, snapshot, schema_version, is_autosave, deleted_at')
        .eq('user_id', userId)
        .order('updated_at', { ascending: false })
        .limit(limit * 2)
        .retry(false)
        .abortSignal(signal);
      if (!this.isCurrent() || signal.aborted) return;
      if (error || !data) throw new Error(LOAD_ERROR);
      this.applyRemote(data as ChartLayoutSyncRow[]);
      this.scheduleSave();
    } catch {
      if (!signal.aborted) this.publish({ ready: false, status: LOAD_ERROR, canRetry: true });
    }
  }

  private applyRemote(rows: ChartLayoutSyncRow[]): void {
    const { migrate, needsMigration, limit } = this.options;
    const raw = rows.flatMap((row) => {
      const layout = fromChartLayoutRow<Layout>(row);
      return layout ? [layout] : [];
    });
    const migratedIds = new Set(raw.filter(needsMigration).map((layout) => layout.id));
    const remote = migrate(raw);
    const local = this.state.layouts === this.seed ? [] : this.state.layouts;
    let layouts = mergeChartLayouts({
      local,
      remote,
      tombstones: readChartLayoutTombstones(rows),
      limit,
    });
    // `start` has already restored the seed; doing it again would only undo what the user did since.
    const keepsSeed =
      !layouts.length && !rows.length && !this.hadStorage && this.state.layouts === this.seed;
    if (keepsSeed) layouts = this.state.layouts;
    remote.forEach((layout) => {
      if (!migratedIds.has(layout.id)) this.pushed.set(layout.id, layout.updatedAt);
    });
    const remoteActiveId = rows.find((row) => row.is_autosave && !row.deleted_at)?.client_id;
    const requestedId =
      this.activeRevision > 0 ? this.state.activeId : (remoteActiveId ?? this.state.activeId);
    const target = layouts.find((layout) => layout.id === requestedId) ?? layouts[0];
    const previous = local.find((layout) => layout.id === target?.id);
    const shouldRestore =
      target &&
      !keepsSeed &&
      (!previous || target.updatedAt > previous.updatedAt || target.id !== this.state.activeId);
    this.pushedActiveId = remoteActiveId ?? null;
    this.seed = null;
    this.publish({
      layouts,
      activeId: target?.id ?? null,
      ready: true,
      status: '',
      canRetry: false,
      canImport: (readLegacyChartLayouts<Layout>()?.layouts.length ?? 0) > 0,
    });
    this.persist();
    if (shouldRestore) this.options.restore(target, true);
  }

  replaceLayouts = (update: Layout[] | ((current: Layout[]) => Layout[])): void => {
    if (!this.isCurrent()) return;
    const layouts = (typeof update === 'function' ? update(this.state.layouts) : update).slice(
      0,
      this.options.limit,
    );
    this.seed = null;
    this.publish({ layouts });
    this.persist();
    this.scheduleSave();
  };

  setActiveId = (activeId: string | null): void => {
    if (this.previewingImport) return;
    if (activeId && !this.state.layouts.some((layout) => layout.id === activeId)) activeId = null;
    if (!this.isCurrent() || activeId === this.state.activeId) return;
    this.activeRevision += 1;
    this.publish({ activeId });
    // An untouched loading seed is not an account-owned local snapshot yet.
    if (this.seed === null) this.persist();
    this.scheduleSave();
  };

  private scheduleSave(): void {
    clearTimeout(this.timer);
    if (!this.state.ready || this.options.userId === null || !this.isCurrent()) return;
    this.timer = setTimeout(() => {
      void this.enqueue(() => this.push());
    }, 800);
  }

  private async push(): Promise<void> {
    const { client, userId } = this.options;
    const signal = this.abort.signal;
    if (!client || !userId || !this.isCurrent() || !this.state.ready) return;
    const { layouts, activeId } = this.state;
    const pending = selectChartLayoutsToPush(layouts, this.pushed);
    const active = layouts.find((layout) => layout.id === activeId);
    if (this.pushedActiveId !== activeId && active && !pending.includes(active))
      pending.push(active);
    if (!pending.length && this.pushedActiveId === activeId) return;
    try {
      await this.clearActiveMarker(activeId);
      if (!this.isCurrent() || signal.aborted) return;
      if (pending.length) {
        const { error } = await client
          .from('chart_layouts')
          .upsert(
            pending.map((layout) => toChartLayoutRow(layout, userId, layout.id === activeId)),
            { onConflict: 'user_id,client_id' },
          )
          .abortSignal(signal);
        if (error) throw new Error(SAVE_ERROR);
      }
      if (!this.isCurrent() || signal.aborted) return;
      pending.forEach((layout) => this.pushed.set(layout.id, layout.updatedAt));
      this.pushedActiveId = activeId;
      this.publish({ status: '', canRetry: false });
    } catch {
      if (!signal.aborted) this.publish({ status: SAVE_ERROR, canRetry: true });
    }
  }

  private async clearActiveMarker(activeId: string | null): Promise<void> {
    const { client, userId } = this.options;
    if (!client || !userId || !this.isCurrent()) return;
    let query = client
      .from('chart_layouts')
      .update({ is_autosave: false })
      .eq('user_id', userId)
      .eq('is_autosave', true);
    if (activeId) query = query.neq('client_id', activeId);
    const { error } = await query.abortSignal(this.abort.signal);
    if (error) throw new Error(SAVE_ERROR);
  }

  removeLayout = (id: string): Promise<void> => {
    if (!this.state.ready) {
      this.publish({ status: DELETE_ERROR, canRetry: true });
      return Promise.resolve();
    }
    return this.enqueue(async () => {
      const { client, userId } = this.options;
      const signal = this.abort.signal;
      if (!client || !userId || !this.state.ready) {
        this.publish({ status: DELETE_ERROR, canRetry: true });
        return;
      }
      if (!this.state.layouts.some((layout) => layout.id === id)) return;
      try {
        const { error } = await client
          .from('chart_layouts')
          .update({ deleted_at: new Date().toISOString(), is_autosave: false })
          .eq('user_id', userId)
          .eq('client_id', id)
          .abortSignal(signal);
        if (error) throw new Error(DELETE_ERROR);
        if (!this.isCurrent() || signal.aborted) return;
        this.pushed.delete(id);
        this.replaceLayouts(this.state.layouts.filter((layout) => layout.id !== id));
        if (this.state.activeId === id) {
          const next = this.state.layouts[0];
          this.setActiveId(next?.id ?? null);
          this.options.restore(next ?? this.options.createDefault());
        }
        this.publish({ status: '', canRetry: false });
      } catch {
        if (!signal.aborted) this.publish({ status: DELETE_ERROR, canRetry: false });
      }
    });
  };

  retry = (): void => {
    void this.enqueue(() => (this.state.ready ? this.push() : this.hydrate()));
  };

  importLegacy = (): void => {
    if (!this.isCurrent() || !this.state.ready || !this.options.userId) return;
    const legacy = readLegacyChartLayouts<Layout>();
    if (!legacy) return;
    const previousActive = this.state.layouts.find((layout) => layout.id === this.state.activeId);
    let restoreAttempted = false;
    const restorePreview = (layout: Layout): void => {
      this.previewingImport = true;
      try {
        this.options.restore(layout);
      } finally {
        this.previewingImport = false;
      }
    };
    try {
      const now = Date.now();
      const imported = this.options.migrateLegacy(legacy.layouts).map((layout, index) => ({
        ...layout,
        id: `imported-${now}-${index}`,
        createdAt: now,
        updatedAt: now,
      }));
      if (imported[0]) {
        restoreAttempted = true;
        restorePreview(imported[0]);
      }
      if (!this.isCurrent()) return;
      this.replaceLayouts([...imported, ...this.state.layouts]);
      if (imported[0]) this.setActiveId(imported[0].id);
      this.publish({ canImport: false, status: '', canRetry: false });
    } catch {
      if (restoreAttempted) {
        try {
          restorePreview(previousActive ?? this.options.createDefault());
        } catch {
          // A failed view rollback must not replace the account cache or hide the import error.
        }
      }
      this.publish({ status: IMPORT_ERROR, canRetry: false });
    }
  };
}
