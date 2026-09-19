#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const appDirectory = path.join(repositoryRoot, 'app/procharts');
const baseUrl = 'http://127.0.0.1:3100';
const [command, outputArgument] = process.argv.slice(2);
const outputDirectory = outputArgument && path.resolve(outputArgument);

async function doctor() {
  const require = createRequire(path.join(appDirectory, 'package.json'));
  const { chromium } = require('@playwright/test');
  if (!existsSync(chromium.executablePath())) {
    throw new Error(
      'Chromium is missing. Run: rtk pnpm --dir app/procharts exec playwright install chromium',
    );
  }
  const response = await fetch(`${baseUrl}/docs`, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok || !(await response.text()).includes('ProCharting Documentation')) {
    throw new Error(
      `Expected ProCharting documentation at ${baseUrl}/docs; HTTP ${response.status}`,
    );
  }
  return {
    repositoryRoot,
    revision: execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repositoryRoot,
      encoding: 'utf8',
    }).trim(),
    baseUrl,
    chromium: chromium.executablePath(),
    documentationStatus: response.status,
  };
}

async function drive() {
  if (!outputDirectory) throw new Error('Usage: docs-smoke.mjs drive <new-output-directory>');
  await mkdir(path.dirname(outputDirectory), { recursive: true });
  await mkdir(outputDirectory); // Fail rather than overwrite another run's evidence.
  const proof = {
    featureIds: ['docs-entry', 'docs-navigation', 'docs-theme'],
    entryPoint: '/docs, desktop sidebar',
    startedAt: new Date().toISOString(),
    actions: [],
    consoleErrors: [],
    runtimeExceptions: [],
    failedRequests: [],
    failedResponses: [],
    interceptedAnalytics: [],
    passed: false,
  };
  let browser;
  try {
    proof.doctor = await doctor();
    const require = createRequire(path.join(appDirectory, 'package.json'));
    const { chromium, expect } = require('@playwright/test');
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    const devtools = await context.newCDPSession(page);
    devtools.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      proof.runtimeExceptions.push(
        exceptionDetails.exception?.description ?? exceptionDetails.text,
      );
    });
    devtools.on('Network.loadingFailed', ({ errorText, canceled }) => {
      if (!canceled && errorText !== 'net::ERR_ABORTED') proof.failedRequests.push(errorText);
    });
    devtools.on('Network.responseReceived', ({ response }) => {
      if (response.status >= 400) {
        const url = new URL(response.url);
        proof.failedResponses.push({
          status: response.status,
          url: `${url.origin}${url.pathname}`,
        });
      }
    });
    page.on('console', (message) => {
      if (message.type() === 'error') proof.consoleErrors.push(message.text());
    });
    await devtools.send('Runtime.enable');
    await devtools.send('Network.enable');
    await page.route(
      /^https:\/\/www\.(googletagmanager|google-analytics)\.com\//,
      async (route) => {
        const url = new URL(route.request().url());
        proof.interceptedAnalytics.push(`${url.origin}${url.pathname}`);
        await route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
      },
    );

    async function recordAction(name, action) {
      const entry = { name, startedAt: new Date().toISOString(), passed: false };
      proof.actions.push(entry);
      await action();
      entry.resultUrl = page.url();
      entry.passed = true;
    }

    await recordAction('Open documentation directly', async () => {
      await page.goto(`${baseUrl}/docs`);
      await expect(
        page.getByRole('heading', { level: 1, name: 'ProCharting Documentation' }),
      ).toBeVisible();
      await page.screenshot({ path: path.join(outputDirectory, 'before.png') });
      await writeFile(
        path.join(outputDirectory, 'before.aria.txt'),
        await page.locator('body').ariaSnapshot(),
      );
    });
    await recordAction('Choose Connect MCP server in the desktop sidebar', async () => {
      await page
        .locator('aside.nextra-sidebar')
        .getByRole('link', { name: 'Connect MCP server', exact: true })
        .click();
      await expect(page).toHaveURL(`${baseUrl}/docs/mcp-server`);
      await expect(
        page.getByRole('heading', { level: 1, name: 'Connect the ProCharting MCP server' }),
      ).toBeVisible();
      await expect(page.getByRole('heading', { level: 2, name: 'Codex' })).toBeVisible();
      await expect(page.getByRole('heading', { level: 2, name: 'Claude Code' })).toBeVisible();
    });
    await recordAction('Choose Dark from the theme menu', async () => {
      await page.getByTitle('Change theme').filter({ visible: true }).click();
      await page.getByRole('option', { name: 'Dark', exact: true }).click();
      await expect(page.locator('html')).toHaveClass(/dark/);
    });
    await recordAction('Reload and confirm the selected theme persists', async () => {
      await page.reload();
      await expect(page.locator('html')).toHaveClass(/dark/);
      proof.storedTheme = await page.evaluate(() => localStorage.getItem('procharting-docs-theme'));
      expect(proof.storedTheme).toBe('dark');
      proof.finalUrl = page.url();
      await page.screenshot({ path: path.join(outputDirectory, 'after.png') });
      await writeFile(
        path.join(outputDirectory, 'after.aria.txt'),
        await page.locator('body').ariaSnapshot(),
      );
    });
    expect(proof.consoleErrors).toEqual([]);
    expect(proof.runtimeExceptions).toEqual([]);
    expect(proof.failedRequests).toEqual([]);
    expect(proof.failedResponses).toEqual([]);
    proof.passed = true;
  } catch (error) {
    proof.failure = String(error);
    throw error;
  } finally {
    proof.finishedAt = new Date().toISOString();
    try {
      await writeFile(
        path.join(outputDirectory, 'proof.json'),
        `${JSON.stringify(proof, null, 2)}\n`,
      );
      console.log(`Proof: ${path.join(outputDirectory, 'proof.json')}`);
    } finally {
      await browser?.close();
    }
  }
}

async function clean() {
  if (!outputDirectory) throw new Error('Usage: docs-smoke.mjs clean <output-directory>');
  // Require a recorded run before removing the two known image artifacts.
  await readFile(path.join(outputDirectory, 'proof.json'), 'utf8');
  for (const name of ['before.png', 'after.png']) {
    await rm(path.join(outputDirectory, name), { force: true });
  }
  console.log(`Removed smoke screenshots; textual proof remains in ${outputDirectory}`);
}

try {
  if (command === 'doctor') console.log(JSON.stringify(await doctor(), null, 2));
  else if (command === 'drive') await drive();
  else if (command === 'clean') await clean();
  else
    throw new Error(
      'Usage: docs-smoke.mjs doctor | drive <new-output-directory> | clean <output-directory>',
    );
} catch (error) {
  console.error(String(error));
  process.exitCode = 1;
}
