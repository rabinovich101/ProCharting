// In-memory stand-in for '@/lib/redis-cache' used by the standalone MCP bundle.
// Same get/set surface as the app's Redis-backed cache, scoped to this process.
interface CacheEntry {
  value: unknown;
  expiresAt: number;
}

const store = new Map<string, CacheEntry>();

export const redisJsonCache = {
  get<Value>(key: string): Promise<Value | null> {
    const entry = store.get(key);
    if (!entry) return Promise.resolve(null);
    if (entry.expiresAt <= Date.now()) {
      store.delete(key);
      return Promise.resolve(null);
    }
    return Promise.resolve(entry.value as Value);
  },

  set(key: string, value: unknown, ttlMs: number): Promise<void> {
    store.set(key, { value, expiresAt: Date.now() + ttlMs });
    return Promise.resolve();
  },
};
