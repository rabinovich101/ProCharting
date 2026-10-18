import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// The audit ships as an inline `node -e` payload because it runs through `docker compose exec`
// against whatever image is already deployed -- a new source module would not exist there until
// the next release. Extracting the payload from the script keeps these assertions pointed at the
// exact code that runs in CI rather than a copy that can drift from it.
const scriptPath = fileURLToPath(new URL('../scripts/audit-tail-freshness.sh', import.meta.url));

const loadPayload = async () => {
  const script = await readFile(scriptPath, 'utf8');
  const match = /node --input-type=module -e '([\s\S]*)'\s*$/.exec(script);
  assert.ok(match, 'the audit script should embed exactly one node --input-type=module payload');
  const payload = match[1]!;
  assert.ok(
    !payload.includes("'"),
    'the payload must contain no single quote or the shell quoting around it breaks',
  );
  return payload;
};

const SESSION = {
  sep14: Date.UTC(2026, 8, 14, 13, 30),
  sep15: Date.UTC(2026, 8, 15, 13, 30),
  sep16: Date.UTC(2026, 8, 16, 13, 30),
};

const runAudit = async (
  rows: Array<{ symbol: string; newest: number }>,
  options: { symbols?: string; nowMs?: number; maxBehind?: string; maxAgeDays?: string } = {},
) => {
  const payload = await loadPayload();
  // spawnSync with an argument vector, so no shell parses any of this.
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', payload], {
    encoding: 'utf8',
    timeout: 10_000,
    env: {
      ...process.env,
      AUDIT_VENUE: 'stocks',
      AUDIT_INTERVAL: '1d',
      AUDIT_SYMBOLS: options.symbols ?? rows.map((row) => row.symbol).join(','),
      AUDIT_MAX_SESSIONS_BEHIND: options.maxBehind ?? '2',
      AUDIT_MAX_AGE_DAYS: options.maxAgeDays ?? '5',
      AUDIT_FIXTURE_ROWS: JSON.stringify(rows),
      AUDIT_NOW_MS: String(options.nowMs ?? SESSION.sep16 + 4 * 3_600_000),
    },
  });
  return result;
};

test('every bellwether on the newest session passes', async () => {
  const result = await runAudit([
    { symbol: 'AAPL', newest: SESSION.sep16 },
    { symbol: 'KO', newest: SESSION.sep16 },
  ]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /every bellwether symbol is current/);
});

// A symbol nobody has viewed legitimately lacks the forming bar that a viewed one already
// holds, so one session of spread is normal and must never fail the workflow.
test('one session of spread is tolerated', async () => {
  const result = await runAudit([
    { symbol: 'AAPL', newest: SESSION.sep16 },
    { symbol: 'KO', newest: SESSION.sep15 },
  ]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /KO/);
  assert.match(result.stdout, /1 session\(s\) behind/);
  assert.match(result.stdout, /no bellwether symbol is 2 or more sessions behind/);
  assert.doesNotMatch(result.stdout, /every bellwether symbol is current/);
});

// The nightly workflow runs after the close, so it fails on the first missed session: the
// 2026-10-16 reading, where KO and nine others kept 10-15 while AAPL held 10-16.
test('one session behind fails at the after-close threshold', async () => {
  const result = await runAudit(
    [
      { symbol: 'AAPL', newest: SESSION.sep16 },
      { symbol: 'KO', newest: SESSION.sep15 },
    ],
    { maxBehind: '1' },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /1 bellwether symbol\(s\) at or beyond 1 sessions behind: KO/);
});

// The 2026-09-16 production reading: AAPL had the forming bar, T the previous settled one,
// and F was still two sessions back because the sweep never refreshed it.
test('two sessions behind fails and names the symbol', async () => {
  const result = await runAudit([
    { symbol: 'AAPL', newest: SESSION.sep16 },
    { symbol: 'T', newest: SESSION.sep15 },
    { symbol: 'F', newest: SESSION.sep14 },
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /1 bellwether symbol\(s\) at or beyond 2 sessions behind: F/);
});

test('a symbol with no stored candles fails as absent', async () => {
  const result = await runAudit(
    [
      { symbol: 'AAPL', newest: SESSION.sep16 },
      { symbol: 'KO', newest: SESSION.sep16 },
    ],
    { symbols: 'AAPL,KO,NVDA' },
  );
  assert.equal(result.status, 1);
  assert.match(result.stdout, /NVDA\s+-\s+ABSENT/);
  assert.match(result.stderr, /NVDA/);
});

// Ranking alone cannot see a sweep that stopped for everyone at once: all symbols tie at rank
// zero. This is the case that omission proved necessary.
test('a uniformly stale lake fails on the absolute age floor', async () => {
  const result = await runAudit(
    [
      { symbol: 'AAPL', newest: SESSION.sep14 },
      { symbol: 'KO', newest: SESSION.sep14 },
    ],
    { nowMs: SESSION.sep14 + 9 * 86_400_000 },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /beyond the 5-day floor/);
});

test('a holiday-shortened gap stays inside the age floor', async () => {
  const result = await runAudit(
    [
      { symbol: 'AAPL', newest: SESSION.sep14 },
      { symbol: 'KO', newest: SESSION.sep14 },
    ],
    { nowMs: SESSION.sep14 + 4 * 86_400_000 },
  );
  assert.equal(result.status, 0);
  assert.match(result.stdout, /every bellwether symbol is current/);
});
