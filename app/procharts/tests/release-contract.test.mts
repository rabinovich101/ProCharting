import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { GET as getHealth } from '../app/api/health/route';
import { GET as getReadiness } from '../app/api/ready/route';
import { parseReleaseContract, resolveReleaseContract } from '../lib/release-contract';
import {
  createReleaseContractFile,
  createReleaseContractFromRoutesManifest,
} from '../scripts/create-release-contract.mjs';

const GIT_SHA = '0123456789abcdef0123456789abcdef01234567';
const SYNTHETIC_LOCAL_GIT_SHA = '0000000000000000000000000000000000000000';
const PROXY_TARGET = 'https://supabase-gateway.example.test';
const PROXY_SOURCES = [
  '/auth/v1/:path*',
  '/rest/v1/:path*',
  '/storage/v1/:path*',
  '/functions/v1/:path*',
  '/realtime/v1/:path*',
];

const routesManifest = (target = PROXY_TARGET) => ({
  version: 3,
  rewrites: {
    afterFiles: PROXY_SOURCES.map((source) => ({
      destination: `${target}${source}`,
      source,
    })),
    beforeFiles: [],
    fallback: [],
  },
});

const contract = () => ({
  gitSha: GIT_SHA,
  schemaVersion: 1 as const,
  supabaseProxyTarget: PROXY_TARGET,
});

test('the generator derives the contract from every frozen Supabase rewrite destination', () => {
  assert.deepEqual(
    createReleaseContractFromRoutesManifest({ gitSha: GIT_SHA, routesManifest: routesManifest() }),
    contract(),
  );
  assert.equal(
    createReleaseContractFromRoutesManifest({
      gitSha: SYNTHETIC_LOCAL_GIT_SHA,
      routesManifest: routesManifest(),
    }).gitSha,
    SYNTHETIC_LOCAL_GIT_SHA,
    'the Dockerfile local-build default must still produce a schema-valid immutable contract',
  );
});

test('the generator rejects missing, duplicate, divergent, and non-canonical rewrite destinations', () => {
  const missing = routesManifest();
  missing.rewrites.afterFiles.pop();
  assert.throws(
    () => createReleaseContractFromRoutesManifest({ gitSha: GIT_SHA, routesManifest: missing }),
    /exactly one/u,
  );

  const duplicate = routesManifest();
  duplicate.rewrites.afterFiles.push({ ...duplicate.rewrites.afterFiles[0] });
  assert.throws(
    () => createReleaseContractFromRoutesManifest({ gitSha: GIT_SHA, routesManifest: duplicate }),
    /exactly one/u,
  );

  const divergent = routesManifest();
  divergent.rewrites.afterFiles[2].destination =
    `https://other-gateway.example.test${PROXY_SOURCES[2]}`;
  assert.throws(
    () => createReleaseContractFromRoutesManifest({ gitSha: GIT_SHA, routesManifest: divergent }),
    /one proxy target/u,
  );

  assert.throws(
    () => createReleaseContractFromRoutesManifest({
      gitSha: GIT_SHA,
      routesManifest: routesManifest('https://user:password@supabase-gateway.example.test'),
    }),
    /canonical HTTP\(S\) origin/u,
  );
  assert.throws(
    () => createReleaseContractFromRoutesManifest({
      gitSha: GIT_SHA,
      routesManifest: routesManifest('https://supabase-gateway.example.test:443'),
    }),
    /canonical HTTP\(S\) origin/u,
  );
  assert.throws(
    () => createReleaseContractFromRoutesManifest({
      gitSha: 'not-a-commit',
      routesManifest: routesManifest(),
    }),
    /40-character commit SHA/u,
  );
});

test('the release-contract file writer emits schema v1 with read-only permissions', async (t) => {
  const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'procharts-release-contract-'));
  const manifestPath = path.join(temporaryDirectory, 'routes-manifest.json');
  const outputPath = path.join(temporaryDirectory, 'release-contract.json');
  t.after(() => fs.rm(temporaryDirectory, { force: true, recursive: true }));
  await fs.writeFile(manifestPath, JSON.stringify(routesManifest()), 'utf8');

  assert.deepEqual(
    createReleaseContractFile({ gitSha: GIT_SHA, outputPath, routesManifestPath: manifestPath }),
    contract(),
  );
  assert.deepEqual(JSON.parse(await fs.readFile(outputPath, 'utf8')), contract());
  assert.equal((await fs.stat(outputPath)).mode & 0o777, 0o444);
});

test('production resolution rejects missing or malformed contracts without environment fallback', async (t) => {
  const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'procharts-release-invalid-'));
  const missingPath = path.join(temporaryDirectory, 'missing.json');
  const invalidPath = path.join(temporaryDirectory, 'invalid.json');
  t.after(() => fs.rm(temporaryDirectory, { force: true, recursive: true }));
  await fs.writeFile(invalidPath, JSON.stringify({ ...contract(), extra: true }), 'utf8');
  const hostileEnvironment = {
    NODE_ENV: 'production',
    PROCHARTS_BUILD_SHA: 'attacker-controlled-sha',
    PROCHARTS_SUPABASE_PROXY_TARGET: 'https://attacker.example.test',
  };

  const missing = resolveReleaseContract({
    contractPath: missingPath,
    environment: hostileEnvironment,
    nodeEnv: 'production',
  });
  const invalid = resolveReleaseContract({
    contractPath: invalidPath,
    environment: hostileEnvironment,
    nodeEnv: 'production',
  });
  assert.deepEqual(missing, { ok: false, reason: 'missing' });
  assert.deepEqual(invalid, { ok: false, reason: 'invalid' });

  assert.equal(missing.ok, false);
  assert.equal(invalid.ok, false);
});

test('the fixed image contract wins over hostile NODE_ENV, env identity, and local file overrides', async (t) => {
  const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'procharts-release-precedence-'));
  const imageContractPath = path.join(temporaryDirectory, 'image-contract.json');
  const hostileLocalPath = path.join(temporaryDirectory, 'hostile-local-contract.json');
  const missingImagePath = path.join(temporaryDirectory, 'missing-image-contract.json');
  t.after(() => fs.rm(temporaryDirectory, { force: true, recursive: true }));
  await fs.writeFile(imageContractPath, JSON.stringify(contract()), 'utf8');
  await fs.writeFile(hostileLocalPath, JSON.stringify({
    gitSha: 'f'.repeat(40),
    schemaVersion: 1,
    supabaseProxyTarget: 'https://attacker.example.test',
  }), 'utf8');
  const hostileEnvironment = {
    NODE_ENV: 'development',
    PROCHARTS_BUILD_SHA: 'attacker-controlled-sha',
    PROCHARTS_RELEASE_CONTRACT_PATH: hostileLocalPath,
    PROCHARTS_SUPABASE_PROXY_TARGET: 'https://attacker.example.test',
  };

  assert.deepEqual(
    resolveReleaseContract({
      contractPath: hostileLocalPath,
      environment: hostileEnvironment,
      imageContractPath,
      imageRuntime: true,
    }),
    { contract: contract(), ok: true, source: 'file' },
  );
  assert.deepEqual(
    resolveReleaseContract({
      contractPath: hostileLocalPath,
      environment: hostileEnvironment,
      imageContractPath: missingImagePath,
      imageRuntime: true,
    }),
    { ok: false, reason: 'missing' },
    'a packaged image missing its fixed contract must not accept a local override or env fallback',
  );
});

test(
  'contract-backed health and readiness ignore hostile runtime identity and proxy variables',
  { concurrency: false },
  async (t) => {
    const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'procharts-release-routes-'));
    const contractPath = path.join(temporaryDirectory, 'release-contract.json');
    await fs.writeFile(contractPath, JSON.stringify(contract()), 'utf8');
    t.after(() => fs.rm(temporaryDirectory, { force: true, recursive: true }));

    const environmentKeys = [
      'MARKET_DATA_URL',
      'NEXT_PUBLIC_SUPABASE_ANON_KEY',
      'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
      'NEXT_PUBLIC_SUPABASE_URL',
      'NODE_ENV',
      'PROCHARTS_BUILD_SHA',
      'PROCHARTS_RELEASE_CONTRACT_PATH',
      'PROCHARTS_SUPABASE_PROXY_TARGET',
      'SCANNER_URL',
      'SUPABASE_PUBLIC_URL',
      'SUPABASE_PUBLISHABLE_KEY',
    ] as const;
    const originalEnvironment = new Map(
      environmentKeys.map((key) => [key, Object.hasOwn(process.env, key) ? process.env[key] : undefined]),
    );
    const originalFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = originalFetch;
      for (const [key, value] of originalEnvironment) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    delete process.env.MARKET_DATA_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'public-readiness-key';
    delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://public-supabase.example.test';
    process.env.NODE_ENV = 'test';
    process.env.PROCHARTS_BUILD_SHA = 'attacker-controlled-sha';
    process.env.PROCHARTS_RELEASE_CONTRACT_PATH = contractPath;
    process.env.PROCHARTS_SUPABASE_PROXY_TARGET = 'https://attacker.example.test';
    delete process.env.SCANNER_URL;
    delete process.env.SUPABASE_PUBLIC_URL;
    delete process.env.SUPABASE_PUBLISHABLE_KEY;

    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input) => {
      requestedUrls.push(String(input));
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const healthResponse = getHealth();
    const healthPayload = await healthResponse.json();
    assert.equal(healthResponse.status, 200);
    assert.equal(healthPayload.sha, GIT_SHA);

    const readinessResponse = await getReadiness();
    const readinessPayload = await readinessResponse.json();
    assert.equal(readinessResponse.status, 200);
    assert.equal(readinessPayload.sha, GIT_SHA);
    assert.deepEqual(requestedUrls, [`${PROXY_TARGET}/auth/v1/health`]);

    const serializedResponses = JSON.stringify([healthPayload, readinessPayload]);
    assert.equal(serializedResponses.includes('attacker-controlled-sha'), false);
    assert.equal(serializedResponses.includes('attacker.example.test'), false);
  },
);

test('runtime parsing accepts only the exact schema-v1 contract shape', () => {
  assert.deepEqual(parseReleaseContract(contract()), contract());
  assert.equal(parseReleaseContract({ ...contract(), schemaVersion: 2 }), null);
  assert.equal(parseReleaseContract({ ...contract(), gitSha: 'unknown' }), null);
  assert.equal(parseReleaseContract({ ...contract(), supabaseProxyTarget: `${PROXY_TARGET}/path` }), null);
  assert.equal(
    parseReleaseContract({ ...contract(), supabaseProxyTarget: `${PROXY_TARGET}:443` }),
    null,
  );
  assert.equal(parseReleaseContract({ ...contract(), extra: true }), null);
});
