import type { SavedWatchlist, SavedWatchlists } from '../../../types/saved-watchlists';
import {
  finishLegacyWatchlistMigration,
  readLegacyWatchlists,
  readWatchlistCache,
  writeWatchlistCache,
  type WatchlistStorage,
} from '../lib/watchlist-storage';
import type { WatchlistRepository } from './watchlist-repository';

export interface WatchlistState extends SavedWatchlists {
  ready: boolean;
  status: string;
}

interface WatchlistControllerOptions {
  userId: string | null;
  repository: WatchlistRepository | null;
  storage: WatchlistStorage | null;
  isCurrentUser: () => boolean;
  createDefault: () => SavedWatchlist;
}

/** Owns one account lifecycle; all reads and writes share a queue and identity guard. */
export class WatchlistController {
  private state: WatchlistState = { lists: [], activeId: null, ready: false, status: '' };
  private listeners = new Set<() => void>();
  private running = false;
  private generation = 0;
  private queue: Promise<void> = Promise.resolve();
  private legacy: SavedWatchlists | null = null;
  private pending = false;
  private revision = 0;

  constructor(private readonly options: WatchlistControllerOptions) {}

  getSnapshot = (): WatchlistState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private isCurrent = (generation: number): boolean =>
    this.running && this.generation === generation && this.options.isCurrentUser();

  private publish = (patch: Partial<WatchlistState>): void => {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  };

  private persist = (): void =>
    writeWatchlistCache(this.options.storage, this.options.userId, {
      snapshot: { lists: this.state.lists, activeId: this.state.activeId },
      pending: this.pending,
    });

  private enqueue = (operation: (generation: number) => Promise<void>): void => {
    const generation = this.generation;
    this.queue = this.queue.then(async () => {
      if (!this.isCurrent(generation)) return;
      try {
        await operation(generation);
      } catch {
        if (this.isCurrent(generation)) {
          this.publish({ status: 'Watchlists could not sync. Reconnect or retry.' });
        }
      }
    });
  };

  start = (): void => {
    this.running = true;
    this.generation += 1;
    const { storage, userId, createDefault } = this.options;
    this.legacy = readLegacyWatchlists(storage, userId);
    if (userId === null) {
      const initial = readWatchlistCache(storage, null)?.snapshot ?? this.legacy;
      const list = createDefault();
      this.publish({ ...(initial ?? { lists: [list], activeId: list.id }), ready: true });
      return;
    }
    if (!this.options.repository) {
      this.publish({ status: 'Watchlists could not sync. Reconnect or retry.' });
      return;
    }
    this.enqueue(this.refresh);
  };

  stop = (): void => {
    this.running = false;
    this.generation += 1;
  };

  private refresh = async (generation: number): Promise<void> => {
    const { repository, userId, storage, createDefault } = this.options;
    if (!repository || !userId) return;
    if (this.state.ready && this.pending) {
      await this.push(generation);
      return;
    }
    let remote = await repository.read(userId);
    if (!this.isCurrent(generation)) return;
    if (remote === null) {
      const empty = { ...createDefault(), sections: [] };
      await repository.initialize(userId, this.legacy ?? { lists: [empty], activeId: empty.id });
      if (!this.isCurrent(generation)) return;
      // Another browser may initialize during the read. Never replace its saved row.
      remote = await repository.read(userId);
      if (!this.isCurrent(generation)) return;
      if (remote === null) throw new Error('Watchlists initialization did not complete.');
    }
    // A refresh that began before an edit must not replace that edit on completion.
    if (this.pending) {
      await this.push(generation);
      return;
    }
    const cached = !this.state.ready ? readWatchlistCache(storage, userId) : null;
    this.pending = cached?.pending === true;
    this.publish({
      ...(this.pending && cached ? cached.snapshot : remote),
      ready: true,
      status: '',
    });
    this.persist();
    finishLegacyWatchlistMigration(storage, userId);
    if (this.pending) await this.push(generation);
  };

  private push = async (generation: number): Promise<void> => {
    const { repository, userId } = this.options;
    if (!repository || !userId || !this.pending || !this.isCurrent(generation)) return;
    const revision = this.revision;
    const snapshot = { lists: this.state.lists, activeId: this.state.activeId };
    await repository.write(userId, snapshot);
    if (!this.isCurrent(generation) || revision !== this.revision) return;
    this.pending = false;
    this.persist();
    this.publish({ status: '' });
  };

  replaceLists = (lists: SavedWatchlist[]): void => {
    if (!this.state.ready || !this.isCurrent(this.generation)) return;
    const next = lists.slice(0, 20);
    const activeId = next.some((list) => list.id === this.state.activeId)
      ? this.state.activeId
      : (next[0]?.id ?? null);
    this.change({ lists: next, activeId });
  };

  setActiveId = (activeId: string): void => {
    if (!this.state.ready || !this.isCurrent(this.generation)) return;
    if (!this.state.lists.some((list) => list.id === activeId)) return;
    this.change({ lists: this.state.lists, activeId });
  };

  private change = (snapshot: SavedWatchlists): void => {
    this.pending = this.options.userId !== null;
    this.revision += 1;
    this.publish(snapshot);
    this.persist();
    this.enqueue(this.push);
  };

  retry = (): void => this.enqueue(this.refresh);
}
