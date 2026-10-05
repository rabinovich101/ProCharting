import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createArchive } from '../src/archive.mjs';

const filters = { service: '', level: 'all', query: '', since: 1440 };
const entry = (id) => ({
  id,
  service: 'web-client',
  instance: 'test',
  timestamp: new Date().toISOString(),
  level: 'info',
  message: `event-${id}`,
});
async function withDirectory(action) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'procharts-journal-test-'));
  try {
    await action(directory);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

test('accepted event records are durable without rewriting the checkpoint for each POST', () =>
  withDirectory(async (directory) => {
    const archive = await createArchive({ directory });
    await archive.append([entry('checkpoint')], { lastCollectedAt: new Date().toISOString() });
    const checkpoint = await fs.readFile(join(directory, 'archive.json'));
    const before = await fs.stat(join(directory, 'archive.json'));
    for (let index = 0; index < 100; index += 1) await archive.append([entry(`ingest-${index}`)]);
    const after = await fs.stat(join(directory, 'archive.json'));
    assert.equal(after.ino, before.ino);
    assert.equal(after.mtimeMs, before.mtimeMs);
    assert.deepEqual(await fs.readFile(join(directory, 'archive.json')), checkpoint);
    const restored = await createArchive({ directory });
    assert.equal(restored.query(filters).entries.length, 101);
    assert.equal(restored.getState().sequence, 101);
    assert.ok(restored.metadata().journalBytes > 0);
  }));

test('passive reads never truncate a live writer tail or remove its checkpoint temporary file', () =>
  withDirectory(async (directory) => {
    const archive = await createArchive({ directory });
    await archive.append([entry('checkpoint')], { lastCollectedAt: new Date().toISOString() });
    await archive.append([entry('journal')]);
    const journalPath = join(directory, 'events.jsonl');
    const valid = await fs.readFile(journalPath);
    await fs.appendFile(journalPath, '{"sequence":3,"entries":[');
    const orphan = join(directory, 'archive.json.00000000-0000-0000-0000-000000000001.tmp');
    await fs.writeFile(orphan, 'abandoned temporary checkpoint');
    await fs.writeFile(join(directory, 'keep-me.tmp'), 'unrelated');
    const passive = await createArchive({ directory, readOnly: true });
    assert.equal((await fs.stat(journalPath)).size, valid.length + 25);
    assert.equal(await fs.readFile(orphan, 'utf8'), 'abandoned temporary checkpoint');
    await assert.rejects(passive.append([entry('forbidden')]), /Passive archive/);
    await passive.activate();
    assert.equal((await fs.stat(journalPath)).size, valid.length);
    await assert.rejects(fs.stat(orphan), { code: 'ENOENT' });
    assert.equal(await fs.readFile(join(directory, 'keep-me.tmp'), 'utf8'), 'unrelated');
    await passive.append([entry('after-activation')]);
    const restored = await createArchive({ directory });
    assert.equal(restored.query(filters).entries.length, 3);
  }));

test('checkpoint-before-truncate crash replay neither duplicates entries nor reuses sequence numbers', () =>
  withDirectory(async (directory) => {
    const archive = await createArchive({ directory });
    await archive.append([entry('first')]);
    const priorJournal = await fs.readFile(join(directory, 'events.jsonl'));
    await archive.append([], { lastCollectedAt: new Date().toISOString() });
    await fs.writeFile(join(directory, 'events.jsonl'), priorJournal);
    const restored = await createArchive({ directory });
    await restored.append([entry('second')]);
    assert.equal(restored.getState().sequence, 3);
    const reloaded = await createArchive({ directory });
    assert.deepEqual(
      new Set(reloaded.query(filters).entries.map((item) => item.id)),
      new Set(['first', 'second']),
    );
  }));

test('journal capacity triggers bounded compaction and oversize or malformed interior records fail closed', () =>
  withDirectory(async (directory) => {
    const archive = await createArchive({ directory, journalByteLimit: 600 });
    for (let index = 0; index < 10; index += 1) await archive.append([entry(String(index))]);
    assert.ok((await fs.stat(join(directory, 'events.jsonl'))).size <= 600);
    assert.equal(
      (await createArchive({ directory, journalByteLimit: 600 })).query(filters).entries.length,
      10,
    );
    await fs.writeFile(join(directory, 'events.jsonl'), 'x'.repeat(601));
    await assert.rejects(
      createArchive({ directory, journalByteLimit: 600 }),
      /journal could not be loaded/,
    );
    await fs.writeFile(join(directory, 'events.jsonl'), 'invalid interior\n');
    await assert.rejects(createArchive({ directory }), /journal could not be loaded/);
  }));

function failingStorage(operation) {
  let fail = true;
  return {
    ...fs,
    async open(path, flags, mode) {
      const handle = await fs.open(path, flags, mode);
      if (!String(path).endsWith('/events.jsonl') || flags !== 'a') return handle;
      return {
        writeFile: handle.writeFile.bind(handle),
        close: handle.close.bind(handle),
        async sync() {
          if (operation === 'sync' && fail) {
            fail = false;
            throw new Error('Synthetic journal fsync failure');
          }
          return handle.sync();
        },
        async truncate(length) {
          if (operation === 'truncate' && fail) {
            fail = false;
            throw new Error('Synthetic journal truncate failure');
          }
          return handle.truncate(length);
        },
      };
    },
  };
}

test('failed journal fsync does not acknowledge or publish the uncommitted event', () =>
  withDirectory(async (directory) => {
    const archive = await createArchive({ directory, storage: failingStorage('sync') });
    await assert.rejects(archive.append([entry('failed')]), /fsync failure/);
    assert.equal(archive.getState().sequence, 0);
    assert.equal(archive.query(filters).entries.length, 0);
    await archive.append([entry('accepted')]);
    assert.equal((await createArchive({ directory })).query(filters).entries[0].id, 'accepted');
  }));

test('failed journal truncate after a committed checkpoint cannot cause duplicate future sequences', () =>
  withDirectory(async (directory) => {
    const initial = await createArchive({ directory });
    await initial.append([entry('first')]);
    const archive = await createArchive({ directory, storage: failingStorage('truncate') });
    await assert.rejects(
      archive.append([], { lastCollectedAt: new Date().toISOString() }),
      /truncate failure/,
    );
    assert.equal(archive.getState().sequence, 2);
    await archive.append([entry('second')]);
    assert.equal(archive.getState().sequence, 3);
    assert.equal((await createArchive({ directory })).query(filters).entries.length, 2);
  }));

test('checkpoint and journal entries from older versions are re-redacted when loaded', () =>
  withDirectory(async (directory) => {
    await fs.writeFile(
      join(directory, 'archive.json'),
      JSON.stringify({
        version: 1,
        sequence: 1,
        entries: [
          {
            ...entry('legacy'),
            message: '--token fixture-secret',
            context: { _CMDLINE: 'opaque-fixture' },
          },
        ],
        incidents: [],
        seen: {},
        trimmed: false,
      }),
    );
    await fs.writeFile(
      join(directory, 'events.jsonl'),
      JSON.stringify({
        sequence: 2,
        entries: [{ ...entry('legacy-journal'), message: 'Authorization: Bearer fixture-secret' }],
      }) + '\n',
    );
    const archive = await createArchive({ directory });
    assert.doesNotMatch(JSON.stringify(archive.query(filters)), /fixture-secret|opaque-fixture/);
  }));

test('passive startup retries a checkpoint changed by the active writer during its read', () =>
  withDirectory(async (directory) => {
    const active = await createArchive({ directory });
    await active.append([entry('first')], { lastCollectedAt: new Date().toISOString() });
    let switchCheckpoint = true;
    const storage = {
      ...fs,
      async readFile(path, encoding) {
        const contents = await fs.readFile(path, encoding);
        if (String(path).endsWith('/archive.json') && switchCheckpoint) {
          switchCheckpoint = false;
          await active.append([entry('second')], { lastCollectedAt: new Date().toISOString() });
          await active.append([entry('third')]);
        }
        return contents;
      },
    };
    const passive = await createArchive({ directory, readOnly: true, storage });
    assert.equal(passive.query(filters).entries.length, 3);
  }));

test('checkpoint rename is directory-synced before any acknowledged journal record is truncated', () =>
  withDirectory(async (directory) => {
    const order = [];
    const storage = {
      ...fs,
      async rename(from, to) {
        await fs.rename(from, to);
        order.push('rename');
      },
      async open(path, flags, mode) {
        const handle = await fs.open(path, flags, mode);
        return {
          writeFile: handle.writeFile.bind(handle),
          close: handle.close.bind(handle),
          async sync() {
            await handle.sync();
            order.push(path === directory ? 'directory-sync' : 'file-sync');
          },
          async truncate(length) {
            order.push('journal-truncate');
            await handle.truncate(length);
          },
        };
      },
    };
    const archive = await createArchive({ directory, storage });
    await archive.append([entry('durable')]);
    assert.ok(order.indexOf('file-sync') < order.indexOf('directory-sync'));
    order.length = 0;
    await archive.append([], { lastCollectedAt: new Date().toISOString() });
    assert.ok(order.indexOf('rename') < order.indexOf('directory-sync'));
    assert.ok(order.indexOf('directory-sync') < order.indexOf('journal-truncate'));
  }));
