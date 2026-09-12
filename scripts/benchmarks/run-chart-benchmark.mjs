#!/usr/bin/env node
// Launch an isolated, authenticated browser for explicitly requested benchmark reruns.
import fs from 'node:fs/promises';
import { mkdtempSync, chmodSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const baseUrl = 'https://procharts.thefiscalwire.com';
const allowed = ['venue', 'suite', 'seconds', 'output-dir', 'market-state'];
const help = `Usage: node scripts/benchmarks/run-chart-benchmark.mjs [options]
  --venue=crypto|stocks|both       Default: stocks
  --suite=ramp,mixed,unique        Comma-separated suites; default: all three
  --seconds=12                    Sample duration, 3-60 seconds
  --output-dir=PATH               New report directory; default: timestamped docs/benchmarks/runs
  --market-state=closed|open|unspecified  Descriptive label only; default: unspecified
  --help                         Print help without reading credentials or opening a browser
Uses the repository Playwright Chromium, root .env test credentials, and the production UI.
Requires Auto-save OFF. No cloud layouts, screenshots, or authentication exports are saved.`;

if (process.argv.includes('--help')) {
  console.log(help);
  process.exit(0);
}
let options;
try {
  options = Object.fromEntries(
    process.argv.slice(2).map((arg) => {
      const match = arg.match(/^--([a-z-]+)=(.+)$/);
      if (!match || !allowed.includes(match[1])) throw new Error('Use --help for valid options.');
      return [match[1], match[2]];
    }),
  );
  options.venue ||= 'stocks';
  options.suites = (options.suite || 'ramp,mixed,unique').split(',');
  options.seconds = Number(options.seconds || 12);
  options.marketState = options['market-state'] || 'unspecified';
  if (
    !['crypto', 'stocks', 'both'].includes(options.venue) ||
    !['closed', 'open', 'unspecified'].includes(options.marketState) ||
    !Number.isInteger(options.seconds) ||
    options.seconds < 3 ||
    options.seconds > 60 ||
    options.suites.some((suite) => !['ramp', 'mixed', 'unique'].includes(suite)) ||
    new Set(options.suites).size !== options.suites.length
  ) {
    throw new Error('Invalid option value. Use --help for supported values.');
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const startedUtc = new Date().toISOString();
const outputDir = path.resolve(
  options['output-dir'] ||
    path.join(root, 'docs/benchmarks/runs', startedUtc.replace(/[:.]/g, '-')),
);
const metadata = {
  startedUtc,
  finishedUtc: null,
  status: 'starting',
  baseUrl,
  venue: options.venue,
  suites: options.suites,
  seconds: options.seconds,
  marketState: options.marketState,
  health: null,
  localGitSHA: null,
  runs: [],
};
let profile, browserProcess, browser, child, cleanupPromise;
let ownsMetadata = false;
let interrupted = false;
let stage = 'initialization';

async function stopOwnedProcess(ownedProcess) {
  if (!ownedProcess?.pid || ownedProcess.exitCode !== null || ownedProcess.signalCode !== null)
    return;
  const closed = new Promise((resolve) => ownedProcess.once('close', resolve));
  ownedProcess.kill('SIGTERM');
  const timer = setTimeout(() => ownedProcess.kill('SIGKILL'), 3000);
  await closed;
  clearTimeout(timer);
}

async function cleanup() {
  cleanupPromise ||= (async () => {
    await stopOwnedProcess(child);
    if (browser)
      await Promise.race([
        browser.close().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
    await stopOwnedProcess(browserProcess);
    if (profile) await fs.rm(profile, { recursive: true, force: true });
  })();
  return cleanupPromise;
}

async function saveMetadata() {
  await fs.writeFile(
    path.join(outputDir, 'metadata.json'),
    JSON.stringify(metadata, null, 2) + '\n',
    { mode: 0o600 },
  );
}

for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, async () => {
    interrupted = true;
    process.exitCode = signal === 'SIGINT' ? 130 : 143;
    await cleanup();
  });

try {
  stage = 'reading test credentials';
  // Parse only these keys. Unquoted # is literal, matching this repository's test password.
  const credentials = {};
  for (const line of (await fs.readFile(path.join(root, '.env'), 'utf8')).split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?(TEST_EMAIL|TEST_PASSWORD)\s*=\s*(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if (value.startsWith('"') || value.startsWith("'")) {
      const end = value.indexOf(value[0], 1);
      if (end < 0 || !/^\s*(?:#.*)?$/.test(value.slice(end + 1))) {
        throw new Error('Invalid quoted test credential.');
      }
      value = value.slice(1, end);
    }
    credentials[match[1]] = value;
  }
  if (!credentials.TEST_EMAIL || !credentials.TEST_PASSWORD)
    throw new Error('Missing test credentials.');
  stage = 'creating report directory';
  await fs.mkdir(outputDir, { recursive: true, mode: 0o700 });
  if ((await fs.readdir(outputDir)).length) throw new Error('Report directory must be empty.');
  await fs.writeFile(path.join(outputDir, 'metadata.json'), '{}\n', { flag: 'wx', mode: 0o600 });
  ownsMetadata = true;
  try {
    metadata.localGitSHA = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    /* A source checkout is optional; deployed release remains independently recorded. */
  }
  stage = 'launching isolated Chromium';
  // Prevent optional Playwright debug logging from echoing authentication operations.
  for (const key of ['DEBUG', 'PWDEBUG', 'NODE_DEBUG']) delete process.env[key];
  const { chromium } = createRequire(path.join(root, 'app/procharts/package.json'))(
    '@playwright/test',
  );
  if (interrupted) throw new Error('Interrupted.');
  profile = mkdtempSync(path.join(os.tmpdir(), 'prochart-benchmark-'));
  chmodSync(profile, 0o700);
  browserProcess = spawn(
    chromium.executablePath(),
    [
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--password-store=basic',
      '--use-mock-keychain',
      '--window-size=1920,1080',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  let launchFailed = false;
  browserProcess.once('error', () => {
    launchFailed = true;
  });
  let port;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (
      interrupted ||
      launchFailed ||
      browserProcess.exitCode !== null ||
      browserProcess.signalCode !== null
    )
      throw new Error('Chromium did not start.');
    try {
      port = (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0];
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (/^\d+$/.test(port || '') && Number(port) > 0 && Number(port) <= 65535) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!/^\d+$/.test(port || '') || Number(port) < 1 || Number(port) > 65535) {
    throw new Error('Chromium debugging endpoint did not become ready.');
  }
  const endpoint = `http://127.0.0.1:${port}`;
  browser = await chromium.connectOverCDP(endpoint);
  metadata.browserVersion = browser.version();
  const page = browser.contexts()[0].pages()[0];
  page.setDefaultTimeout(30_000);
  stage = 'authenticating through the UI';
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Log in', exact: true }).first().click();
  await page.locator('#auth-email-input').fill(credentials.TEST_EMAIL);
  await page.locator('#auth-password-input').fill(credentials.TEST_PASSWORD);
  await page.getByRole('button', { name: 'Log in', exact: true }).last().click();
  delete credentials.TEST_EMAIL;
  delete credentials.TEST_PASSWORD;
  await page.getByRole('button', { name: 'Layout setup', exact: true }).waitFor();
  stage = 'checking Auto-save is off';
  await page.getByRole('button', { name: 'Manage layouts', exact: true }).click();
  const autoSave = await page
    .getByRole('menuitemcheckbox', { name: /^Auto-save/ })
    .getAttribute('aria-checked');
  if (autoSave !== 'false') throw new Error('Auto-save must be explicitly off.');
  await page.keyboard.press('Escape');
  stage = 'reading health metadata';
  try {
    const response = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(10_000) });
    const body = await response.json();
    const safeValue = (value) =>
      typeof value === 'string' && /^[a-zA-Z0-9._-]{1,100}$/.test(value) ? value : null;
    const safeSha = (value) =>
      typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value) ? value : null;
    metadata.health = {
      checkedUtc: new Date().toISOString(),
      httpStatus: response.status,
      status: safeValue(body.status),
      sha: safeSha(body.sha),
      release: safeValue(body.release),
    };
  } catch {
    metadata.health = { checkedUtc: new Date().toISOString(), unavailable: true };
  }
  metadata.status = 'running';
  await saveMetadata();
  for (const venue of options.venue === 'both' ? ['crypto', 'stocks'] : [options.venue]) {
    for (const suite of options.suites) {
      stage = `${venue} ${suite} benchmark`;
      const report = `${venue}-${suite}.jsonl`;
      const run = { venue, suite, report, startedUtc: new Date().toISOString() };
      metadata.runs.push(run);
      await saveMetadata();
      if (interrupted) throw new Error('Interrupted.');
      child = spawn(
        process.execPath,
        [
          path.join(root, 'scripts/benchmarks/chart-browser-benchmark.mjs'),
          `--cdp=${endpoint}`,
          `--venue=${venue}`,
          `--suite=${suite}`,
          `--seconds=${options.seconds}`,
          '--indicators=none',
          `--output=${path.join(outputDir, report)}`,
          ...(metadata.localGitSHA ? [`--commit=${metadata.localGitSHA}`] : []),
        ],
        { cwd: root, stdio: 'inherit' },
      );
      const code = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', resolve);
      });
      run.finishedUtc = new Date().toISOString();
      run.exitCode = code;
      await saveMetadata();
      if (code !== 0) throw new Error('Benchmark suite failed.');
    }
  }
  metadata.status = interrupted ? 'interrupted' : 'complete';
  if (!interrupted) console.log(`Benchmark reports: ${outputDir}`);
} catch {
  metadata.status = interrupted ? 'interrupted' : 'failed';
  metadata.failureStage = stage;
  console.error(`Benchmark stopped during ${stage}. No authentication details were logged.`);
  if (!interrupted) process.exitCode = 1;
} finally {
  metadata.finishedUtc = new Date().toISOString();
  try {
    if (ownsMetadata) await saveMetadata();
  } finally {
    await cleanup();
  }
}
