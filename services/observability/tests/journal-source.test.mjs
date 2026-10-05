import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { readJournal, SOURCE_BYTE_LIMIT, SOURCE_LINE_LIMIT } from '../src/sources.mjs';

const row = (id, timestamp, message = 'event') =>
  JSON.stringify({
    __CURSOR: id,
    __REALTIME_TIMESTAMP: String(timestamp),
    MESSAGE: message,
    PRIORITY: '3',
  });

function journalDependencies(scripts, options = {}) {
  const calls = [];
  const children = [];
  return {
    calls,
    children,
    timeoutMs: options.timeoutMs ?? 100,
    async stat(directory) {
      const error = options.statErrors?.[directory.endsWith('/runtime') ? 'runtime' : 'persistent'];
      if (error) throw Object.assign(new Error('Unavailable fixture directory'), { code: error });
      return { isDirectory: () => true };
    },
    spawn(command, args, spawnOptions) {
      calls.push({ command, args, options: spawnOptions });
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.killed = false;
      child.kill = () => {
        if (!child.killed) {
          child.killed = true;
          queueMicrotask(() => child.emit('close', null));
        }
        return true;
      };
      children.push(child);
      const label = args[args.indexOf('--directory') + 1].endsWith('/runtime')
        ? 'runtime'
        : 'persistent';
      setImmediate(() => {
        if (child.killed) return;
        if (scripts[label]) scripts[label](child);
        else child.emit('close', 0);
      });
      return child;
    },
  };
}

test('journal requests only safe fields and newest records, merges by timestamp and deduplicates cursors', async () => {
  const recent = Array.from({ length: 200 }, (_, index) => row(`recent-${index}`, 1000 + index));
  const older = Array.from({ length: 200 }, (_, index) => row(`older-${index}`, 100 + index));
  const dependencies = journalDependencies({
    persistent(child) {
      const data = Buffer.from(recent.join('\n') + '\n' + row('unicode', 1500, 'ניסוי') + '\n');
      child.stdout.write(data.subarray(0, 47));
      child.stdout.write(data.subarray(47));
      child.emit('close', 0);
    },
    runtime(child) {
      child.stdout.write(older.join('\n') + '\n' + recent[0] + '\n');
      child.emit('close', 0);
    },
  });
  const result = await readJournal('cloudflared.service', 1, undefined, dependencies);
  assert.equal(result.lines.length, SOURCE_LINE_LIMIT);
  assert.equal(result.truncated, true);
  assert.equal(result.unavailableDirectories, 0);
  const records = result.lines.map(JSON.parse);
  assert.equal(records[0].MESSAGE, 'ניסוי');
  assert.equal(records.filter((record) => record.__CURSOR === 'recent-0').length, 1);
  assert.equal(records.filter((record) => record.__CURSOR.startsWith('recent-')).length, 200);
  for (let index = 1; index < records.length; index++) {
    assert.ok(
      Number(records[index - 1].__REALTIME_TIMESTAMP) >=
        Number(records[index].__REALTIME_TIMESTAMP),
    );
  }
  for (const call of dependencies.calls) {
    assert.equal(call.command, 'journalctl');
    assert.ok(call.args.includes('--reverse'));
    const fields = call.args.find((argument) => argument.startsWith('--output-fields='));
    assert.ok(fields.includes('MESSAGE'));
    assert.ok(fields.includes('__REALTIME_TIMESTAMP'));
    assert.ok(!fields.includes('_CMDLINE'));
    assert.ok(!fields.includes('ENV'));
    assert.equal(call.options.stdio[0], 'ignore');
  }
});

test('journal byte bound keeps complete newest rows and stops instead of discarding the tail', async () => {
  const dependencies = journalDependencies({
    persistent(child) {
      child.stdout.write(row('newest', 2000) + '\n');
      child.stdout.write(row('too-large', 1000, 'x'.repeat(SOURCE_BYTE_LIMIT)) + '\n');
    },
  });
  const result = await readJournal('cloudflared.service', 1, undefined, dependencies);
  assert.deepEqual(
    result.lines.map((line) => JSON.parse(line).__CURSOR),
    ['newest'],
  );
  assert.equal(result.truncated, true);
  assert.equal(result.unavailableDirectories, 0);
  assert.equal(dependencies.children[0].killed, true);
});

test('journal with an oversized first row and no other directory is unavailable', async () => {
  const dependencies = journalDependencies(
    {
      persistent(child) {
        child.stdout.write(row('too-large', 1000, 'x'.repeat(SOURCE_BYTE_LIMIT)) + '\n');
      },
    },
    { statErrors: { runtime: 'ENOENT' } },
  );
  await assert.rejects(
    readJournal('cloudflared.service', 1, undefined, dependencies),
    /unavailable/,
  );
  assert.equal(dependencies.children[0].killed, true);
});

test('oversized first row leaves an alternate readable journal explicitly partial', async () => {
  const dependencies = journalDependencies({
    persistent(child) {
      child.stdout.write(row('too-large', 1000, 'x'.repeat(SOURCE_BYTE_LIMIT)) + '\n');
    },
    runtime(child) {
      child.stdout.write(row('readable', 2000) + '\n');
      child.emit('close', 0);
    },
  });
  const result = await readJournal('cloudflared.service', 1, undefined, dependencies);
  assert.deepEqual(
    result.lines.map((line) => JSON.parse(line).__CURSOR),
    ['readable'],
  );
  assert.equal(result.unavailableDirectories, 1);
});

test('journal timeout preserves complete rows and explicitly reports partial coverage', async () => {
  const dependencies = journalDependencies(
    {
      persistent(child) {
        child.stdout.write(row('before-timeout', 1000) + '\n');
      },
    },
    { timeoutMs: 20 },
  );
  const result = await readJournal('caddy.service', 1, undefined, dependencies);
  assert.equal(result.lines.length, 1);
  assert.equal(result.truncated, true);
  assert.equal(result.unavailableDirectories, 1);
  assert.equal(dependencies.children[0].killed, true);
});

test('journal abort preserves complete rows but never reports the source as complete', async () => {
  const controller = new AbortController();
  const dependencies = journalDependencies({
    persistent(child) {
      child.stdout.write(row('before-abort', 1000) + '\n');
      controller.abort();
    },
  });
  const result = await readJournal('caddy.service', 1, controller.signal, dependencies);
  assert.equal(result.lines.length, 1);
  assert.equal(result.truncated, true);
  assert.ok(result.unavailableDirectories >= 1);
});

test('absent optional journal directory does not create false partial coverage', async () => {
  const dependencies = journalDependencies(
    {
      persistent(child) {
        child.stdout.write(row('available', 1000) + '\n');
        child.emit('close', 0);
      },
    },
    { statErrors: { runtime: 'ENOENT' } },
  );
  const result = await readJournal('cloudflared.service', 1, undefined, dependencies);
  assert.equal(result.lines.length, 1);
  assert.equal(result.unavailableDirectories, 0);
  assert.equal(result.truncated, false);
  assert.equal(dependencies.calls.length, 1);
});

test('unreadable existing journal directory remains partial and wholly absent journals unavailable', async () => {
  const readable = journalDependencies({}, { statErrors: { runtime: 'EACCES' } });
  const result = await readJournal('cloudflared.service', 1, undefined, readable);
  assert.equal(result.unavailableDirectories, 1);
  const absent = journalDependencies(
    {},
    { statErrors: { persistent: 'ENOENT', runtime: 'ENOENT' } },
  );
  await assert.rejects(readJournal('cloudflared.service', 1, undefined, absent), /unavailable/);
  const timedOut = journalDependencies(
    { persistent() {} },
    { timeoutMs: 20, statErrors: { runtime: 'ENOENT' } },
  );
  await assert.rejects(readJournal('cloudflared.service', 1, undefined, timedOut), /unavailable/);
});

test('journal warnings and failed exits retain readable rows with truthful partial coverage', async () => {
  const dependencies = journalDependencies({
    persistent(child) {
      child.stdout.write(row('readable', 1000) + '\n');
      child.stderr.write('A journal file has an unsupported feature.');
      child.emit('close', 0);
    },
    runtime(child) {
      child.stdout.write(row('also-readable', 2000) + '\n');
      child.emit('close', 1);
    },
  });
  const result = await readJournal('cloudflared.service', 1, undefined, dependencies);
  assert.equal(result.lines.length, 2);
  assert.equal(result.unavailableDirectories, 2);
  assert.equal(result.truncated, true);
});
