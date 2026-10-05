import * as filesystem from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { redactLogValue } from './redaction.mjs';

const RETENTION_HOURS = 24;
const SERVICE_ENTRY_LIMIT = 1000;
const SERVICE_BYTE_LIMIT = 1024 * 1024;
const JOURNAL_BYTE_LIMIT = 4 * 1024 * 1024;
const ARCHIVE_BYTE_LIMIT = 40 * 1024 * 1024;

/** Keep the normalized envelope from consuming the context's redaction depth budget. */
function redactArchiveEntry(entry) {
  const { context, ...envelope } = entry;
  return {
    ...redactLogValue(envelope),
    ...(context === undefined ? {} : { context: redactLogValue(context) }),
  };
}

/** One active writer owns the snapshot and fsynced event journal; promotion reloads after the old writer stops. */
export async function createArchive({
  directory,
  retentionHours = RETENTION_HOURS,
  serviceEntryLimit = SERVICE_ENTRY_LIMIT,
  serviceByteLimit = SERVICE_BYTE_LIMIT,
  journalByteLimit = JOURNAL_BYTE_LIMIT,
  now = Date.now,
  storage = filesystem,
  readOnly = false,
} = {}) {
  const path = directory ? join(directory, 'archive.json') : null;
  const journalPath = directory ? join(directory, 'events.jsonl') : null;
  const empty = () => ({
    version: 1,
    sequence: 0,
    entries: [],
    incidents: [],
    seen: {},
    trimmed: false,
  });
  let state = empty();
  let journalBytes = 0;
  let pending = Promise.resolve();
  let needsReload = false;
  let journalRollbackBytes = null;
  const entrySizes = new WeakMap();

  function trim(entries) {
    const cutoff = now() - retentionHours * 3600_000;
    const unique = new Map(entries.map((entry) => [entry.id, entry]));
    const counts = new Map();
    const bytes = new Map();
    let trimmed = false;
    const retained = [...unique.values()]
      .filter((entry) => Date.parse(entry.timestamp) >= cutoff)
      .sort((left, right) => right.timestamp.localeCompare(left.timestamp))
      .filter((entry) => {
        let entryBytes = entrySizes.get(entry);
        if (entryBytes === undefined) {
          entryBytes = Buffer.byteLength(JSON.stringify(entry));
          entrySizes.set(entry, entryBytes);
        }
        const count = (counts.get(entry.service) ?? 0) + 1;
        const size = (bytes.get(entry.service) ?? 0) + entryBytes;
        if (count > serviceEntryLimit || size > serviceByteLimit) {
          trimmed = true;
          return false;
        }
        counts.set(entry.service, count);
        bytes.set(entry.service, size);
        return true;
      });
    return { entries: retained, trimmed };
  }

  function nextState(previous, entries, updates = {}, sequence = previous.sequence + 1) {
    const retained = trim([...previous.entries, ...entries]);
    const seen = { ...previous.seen };
    for (const entry of entries) {
      if (!seen[entry.service] || entry.timestamp > seen[entry.service])
        seen[entry.service] = entry.timestamp;
    }
    const incidents = (updates.incidents ?? previous.incidents)
      .filter(
        (incident) => Date.parse(incident.updatedAt ?? incident.openedAt) >= now() - 30 * 86400_000,
      )
      .slice(0, 200);
    return {
      ...previous,
      ...updates,
      ...retained,
      incidents,
      seen,
      sequence,
      trimmed: previous.trimmed || retained.trimmed,
    };
  }

  async function syncDirectory() {
    const handle = await storage.open(directory, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  async function resetJournal(length = 0) {
    // Open without truncation first; an injected or real truncate failure cannot destroy data silently.
    const handle = await storage.open(journalPath, 'a', 0o600);
    try {
      await handle.truncate(length);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await syncDirectory();
    journalBytes = length;
  }

  async function loadOnce() {
    if (!path) return;
    if (!readOnly) await storage.mkdir(directory, { recursive: true, mode: 0o700 });
    let loaded = empty();
    try {
      if ((await storage.stat(path)).size > ARCHIVE_BYTE_LIMIT)
        throw new Error('Archive exceeds size limit');
      const saved = JSON.parse(await storage.readFile(path, 'utf8'));
      if (
        saved.version !== 1 ||
        !Array.isArray(saved.entries) ||
        !Array.isArray(saved.incidents ?? [])
      )
        throw new Error('Invalid archive');
      loaded = {
        ...loaded,
        ...saved,
        entries: saved.entries.map(redactArchiveEntry),
      };
      if (!Number.isSafeInteger(loaded.sequence) || loaded.sequence < 0)
        throw new Error('Invalid archive checkpoint');
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('Archive could not be loaded', { cause: error });
    }
    journalBytes = 0;
    try {
      if ((await storage.stat(journalPath)).size > journalByteLimit)
        throw new Error('Journal exceeds size limit');
      const contents = await storage.readFile(journalPath);
      const completeBytes = contents.lastIndexOf(10) + 1;
      const complete = contents.subarray(0, completeBytes).toString('utf8');
      for (const line of complete.split('\n').filter(Boolean)) {
        const record = JSON.parse(line);
        if (
          !Number.isSafeInteger(record.sequence) ||
          record.sequence <= 0 ||
          !Array.isArray(record.entries)
        )
          throw new Error('Invalid journal record');
        if (record.sequence <= loaded.sequence) continue;
        if (record.sequence !== loaded.sequence + 1) throw new Error('Journal sequence gap');
        loaded = nextState(loaded, record.entries.map(redactArchiveEntry), {}, record.sequence);
      }
      journalBytes = completeBytes;
      // A trailing partial line was never acknowledged; remove it before another append.
      if (!readOnly && completeBytes !== contents.length) await resetJournal(completeBytes);
    } catch (error) {
      if (error.code !== 'ENOENT')
        throw new Error('Event journal could not be loaded', { cause: error });
    }
    state = loaded;
  }
  async function checkpointSignature() {
    try {
      const details = await storage.stat(path);
      return `${details.ino}:${details.size}:${details.mtimeMs}`;
    } catch (error) {
      if (error.code === 'ENOENT') return '';
      throw error;
    }
  }

  async function cleanupAbandonedSnapshots() {
    const entries = await storage.opendir(directory);
    let scanned = 0;
    for await (const entry of entries) {
      if (scanned++ >= 1000) break;
      if (
        /^archive\.json\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/.test(
          entry.name,
        ) &&
        (entry.isFile() || entry.isSymbolicLink())
      )
        await storage.unlink(join(directory, entry.name));
    }
  }

  async function loadFromDisk() {
    if (!path) return;
    if (!readOnly && journalRollbackBytes !== null) {
      await resetJournal(journalRollbackBytes);
      journalRollbackBytes = null;
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const before = readOnly ? await checkpointSignature() : null;
      try {
        await loadOnce();
      } catch (error) {
        if (readOnly && before !== (await checkpointSignature())) continue;
        throw error;
      }
      if (readOnly && before !== (await checkpointSignature())) continue;
      if (!readOnly) await cleanupAbandonedSnapshots();
      needsReload = false;
      return;
    }
    throw new Error('Archive changed while the passive candidate was reading it');
  }
  await loadFromDisk();

  async function compact(next) {
    const temporary = `${path}.${randomUUID()}.tmp`;
    let handle;
    try {
      handle = await storage.open(temporary, 'wx', 0o600);
      await handle.writeFile(JSON.stringify(next));
      await handle.sync();
      await handle.close();
      handle = null;
      await storage.rename(temporary, path);
      // Persist the checkpoint's directory entry before discarding its covered journal records.
      await syncDirectory();
      await resetJournal();
    } finally {
      await handle?.close();
      await storage.unlink(temporary).catch(() => {});
    }
  }

  async function appendJournal(record) {
    const previousBytes = journalBytes;
    let handle;
    try {
      handle = await storage.open(journalPath, 'a', 0o600);
      await handle.writeFile(record);
      await handle.sync();
      await handle.close();
      handle = null;
      await syncDirectory();
      journalBytes += Buffer.byteLength(record);
    } catch (error) {
      await handle?.close();
      // A failed append is not published in memory; remove any unacknowledged bytes before retry.
      journalRollbackBytes = previousBytes;
      try {
        await resetJournal(previousBytes);
        journalRollbackBytes = null;
      } catch {
        /* Future writes stay blocked until rollback succeeds. */
      }
      throw error;
    }
  }

  function enqueue(operation) {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }

  return {
    reload: () => enqueue(loadFromDisk),
    activate: () =>
      enqueue(async () => {
        const wasReadOnly = readOnly;
        readOnly = false;
        try {
          await loadFromDisk();
        } catch (error) {
          readOnly = wasReadOnly;
          throw error;
        }
      }),
    append(entries = [], updates = {}) {
      return enqueue(async () => {
        if (readOnly) throw new Error('Passive archive cannot write');
        if (needsReload) await loadFromDisk();
        const safeEntries = entries.map(redactArchiveEntry);
        const next = nextState(state, safeEntries, updates);
        const record = `${JSON.stringify({ sequence: next.sequence, entries: safeEntries })}\n`;
        const checkpoint =
          Object.keys(updates).length > 0 ||
          journalBytes + Buffer.byteLength(record) > journalByteLimit;
        try {
          if (path) {
            if (checkpoint) await compact(next);
            else await appendJournal(record);
          }
          state = next;
        } catch (error) {
          // A failed fsync/rename/truncate may still have committed some bytes. Reload before assigning another sequence.
          needsReload = true;
          try {
            await loadFromDisk();
          } catch {
            /* Keep the archive blocked until durable state can be read. */
          }
          throw error;
        }
      });
    },
    query(filters, limit = 500) {
      const cutoff = now() - filters.since * 60_000;
      const matches = state.entries.filter(
        (entry) =>
          Date.parse(entry.timestamp) >= cutoff &&
          (!filters.service || entry.service === filters.service) &&
          (filters.level === 'all' || entry.level === filters.level) &&
          (!filters.query || JSON.stringify(entry).toLowerCase().includes(filters.query)),
      );
      return { entries: matches.slice(0, limit), truncated: matches.length > limit };
    },
    getState() {
      const { entries: _entries, ...metadata } = state;
      return structuredClone(metadata);
    },
    metadata() {
      const entries = trim(state.entries).entries;
      return {
        enabled: Boolean(path),
        entryCount: entries.length,
        entryLimit: serviceEntryLimit,
        byteLimit: serviceByteLimit,
        limitsPerService: true,
        retentionHours,
        oldestAt: entries.at(-1)?.timestamp ?? null,
        newestAt: entries[0]?.timestamp ?? null,
        trimmed: state.trimmed,
        lastCollectedAt: state.lastCollectedAt ?? null,
        journalBytes,
        journalByteLimit,
      };
    },
  };
}
