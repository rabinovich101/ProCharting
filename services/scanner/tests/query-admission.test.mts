import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { limitPoolQueries } from '../src/query-admission.ts';

const RESULT: pg.QueryResult = {
  command: 'SELECT', rowCount: 1, oid: 0, fields: [], rows: [{ answer: 42 }],
};
const fakePool = () => {
  const calls: Array<{ args: unknown[]; complete(error?: Error): void }> = [];
  const pool = new pg.Pool();
  pool.query = new Proxy(pool.query, {
    apply(_query, _receiver, args: unknown[]): unknown {
      if (args[0] === 'throw') throw new Error('synchronous query failure');
      const callback = args.length > 1 ? args.at(-1) : undefined;
      let resolve!: (result: pg.QueryResult) => void;
      let reject!: (error: Error) => void;
      const result = typeof callback === 'function' ? undefined : new Promise<pg.QueryResult>((ok, fail) => {
        resolve = ok;
        reject = fail;
      });
      calls.push({
        args,
        complete(error?: Error): void {
          if (typeof callback === 'function') Reflect.apply(callback, undefined, [error ?? null, RESULT]);
          else if (error) reject(error);
          else resolve(RESULT);
        },
      });
      return result;
    },
  });
  return { pool, calls };
};

test('queued queries enter pg in FIFO order only after an active query settles', async () => {
  const { pool, calls } = fakePool();
  limitPoolQueries(pool, 2);
  const pending = ['a', 'b', 'c', 'd'].map((text) => pool.query(text));
  assert.deepEqual(calls.map((call) => call.args[0]), ['a', 'b']);
  calls[1].complete();
  await pending[1];
  assert.deepEqual(calls.map((call) => call.args[0]), ['a', 'b', 'c']);
  calls[2].complete();
  await pending[2];
  assert.deepEqual(calls.map((call) => call.args[0]), ['a', 'b', 'c', 'd']);
  calls[0].complete();
  calls[3].complete();
  assert.deepEqual(await Promise.all(pending), [RESULT, RESULT, RESULT, RESULT]);
  await pool.end();
});

test('rejected and synchronously throwing queries release their permits', async () => {
  const { pool, calls } = fakePool();
  limitPoolQueries(pool, 1);
  await assert.rejects(pool.query('throw'), /synchronous query failure/);
  const failed = assert.rejects(pool.query('failed'), /database failure/);
  const next = pool.query('next');
  assert.equal(calls.length, 1);
  calls[0].complete(new Error('database failure'));
  await failed;
  assert.equal(calls.length, 2);
  calls[1].complete();
  assert.equal(await next, RESULT);
  await pool.end();
});

test('callback overloads preserve config, values, return type and error delivery', async () => {
  const { pool, calls } = fakePool();
  limitPoolQueries(pool, 1);
  const first = pool.query('first');
  const config: pg.QueryArrayConfig = { text: 'select $1', values: [42], rowMode: 'array' };
  const configured = new Promise<void>((resolve, reject) => {
    const returned = pool.query(config, (error, result) => {
      if (error) reject(error);
      else {
        assert.equal(result, RESULT);
        resolve();
      }
    });
    assert.equal(returned, undefined);
  });
  const values = [7];
  const callbackFailure = new Promise<void>((resolve) => {
    assert.equal(pool.query('failure', values, (error) => {
      assert.equal(error.message, 'callback failure');
      resolve();
    }), undefined);
  });
  assert.equal(calls.length, 1);
  calls[0].complete();
  await first;
  assert.equal(calls[1].args[0], config);
  calls[1].complete();
  await configured;
  assert.equal(calls[2].args[1], values);
  calls[2].complete(new Error('callback failure'));
  await callbackFailure;
  await new Promise<void>((resolve) => pool.query('throw', (error) => {
    assert.equal(error.message, 'synchronous query failure');
    resolve();
  }));
  const after = pool.query('after');
  calls[3].complete();
  assert.equal(await after, RESULT);
  await pool.end();
});

test('query admission requires a positive integer capacity', async () => {
  const { pool } = fakePool();
  for (const capacity of [0, -1, 1.5, NaN]) {
    assert.throws(() => limitPoolQueries(pool, capacity), /positive integer/);
  }
  await pool.end();
});
