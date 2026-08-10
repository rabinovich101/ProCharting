import assert from 'node:assert/strict';
import { createRedisJsonCache, type RedisJsonClient } from '../lib/redis-cache.ts';

const values = new Map<string, string>();
const writes: Array<{ key: string; ttl: number; value: string }> = [];

const client: RedisJsonClient = {
  get: async (key) => values.get(key) ?? null,
  set: async (key, value, options) => {
    values.set(key, value);
    writes.push({ key, ttl: options.expiration.value, value });
  },
};

const cache = createRedisJsonCache(async () => client);

await cache.set('ticker:BTCUSDT', { price: 64_100 }, 1_500.1);
assert.deepEqual(writes, [
  {
    key: 'procharting:v1:ticker:BTCUSDT',
    ttl: 1_501,
    value: '{"price":64100}',
  },
]);
assert.deepEqual(await cache.get<{ price: number }>('ticker:BTCUSDT'), { price: 64_100 });

values.set('procharting:v1:invalid', '{');
assert.equal(await cache.get('invalid'), null);

const unavailableCache = createRedisJsonCache(async () => null);
await unavailableCache.set('unused', { value: true }, 1_000);
assert.equal(await unavailableCache.get('unused'), null);

const failingCache = createRedisJsonCache(async () => {
  throw new Error('Redis is unavailable');
});
assert.equal(await failingCache.get('ticker:BTCUSDT'), null);

console.log('Redis JSON cache serialization and graceful fallback passed');
