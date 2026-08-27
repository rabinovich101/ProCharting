#!/usr/bin/env node

import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_ROUTES_MANIFEST_BYTES = 2 * 1024 * 1024;
const GIT_SHA_PATTERN = /^[0-9a-f]{40}$/u;
const EXPECTED_PROXY_REWRITES = [
  '/auth/v1/:path*',
  '/rest/v1/:path*',
  '/storage/v1/:path*',
  '/functions/v1/:path*',
  '/realtime/v1/:path*',
];

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

const parseCanonicalOrigin = (value) => {
  try {
    const url = new URL(value);
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      url.origin !== value
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
};

const collectRewrites = (routesManifest) => {
  if (!isRecord(routesManifest) || routesManifest.version !== 3 || !isRecord(routesManifest.rewrites)) {
    throw new Error('Unsupported Next routes-manifest schema.');
  }

  const groups = ['beforeFiles', 'afterFiles', 'fallback'].map((name) => routesManifest.rewrites[name]);
  if (!groups.every(Array.isArray)) {
    throw new Error('Next routes-manifest rewrite groups are invalid.');
  }
  return groups.flat();
};

export const createReleaseContractFromRoutesManifest = ({ gitSha, routesManifest }) => {
  if (typeof gitSha !== 'string' || !GIT_SHA_PATTERN.test(gitSha)) {
    throw new Error('GIT_SHA must be an exact lowercase 40-character commit SHA.');
  }

  const rewrites = collectRewrites(routesManifest);
  let proxyTarget = null;

  for (const source of EXPECTED_PROXY_REWRITES) {
    const matches = rewrites.filter((rewrite) => isRecord(rewrite) && rewrite.source === source);
    if (matches.length !== 1) {
      throw new Error(`Expected exactly one ${source} rewrite in routes-manifest.json.`);
    }

    const destination = matches[0].destination;
    if (typeof destination !== 'string' || !destination.endsWith(source)) {
      throw new Error(`The ${source} rewrite destination is invalid.`);
    }

    const candidateTarget = destination.slice(0, -source.length);
    const canonicalTarget = parseCanonicalOrigin(candidateTarget);
    if (canonicalTarget === null || destination !== `${canonicalTarget}${source}`) {
      throw new Error(`The ${source} rewrite destination is not a canonical HTTP(S) origin.`);
    }

    if (proxyTarget !== null && proxyTarget !== canonicalTarget) {
      throw new Error('Supabase rewrites do not share one proxy target.');
    }
    proxyTarget = canonicalTarget;
  }

  if (proxyTarget === null) {
    throw new Error('Supabase rewrites are missing from routes-manifest.json.');
  }

  return {
    gitSha,
    schemaVersion: 1,
    supabaseProxyTarget: proxyTarget,
  };
};

const readRoutesManifest = (manifestPath) => {
  const serialized = readFileSync(manifestPath);
  if (serialized.byteLength > MAX_ROUTES_MANIFEST_BYTES) {
    throw new Error('routes-manifest.json exceeds the release-contract size limit.');
  }

  try {
    return JSON.parse(serialized.toString('utf8'));
  } catch {
    throw new Error('routes-manifest.json is not valid JSON.');
  }
};

const writeReleaseContract = (outputPath, contract) => {
  const temporaryPath = `${outputPath}.${process.pid}.tmp`;
  try {
    writeFileSync(temporaryPath, `${JSON.stringify(contract, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    });
    renameSync(temporaryPath, outputPath);
    chmodSync(outputPath, 0o444);
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    throw error;
  }
};

const parseArguments = (argv) => {
  const options = {
    gitSha: '',
    outputPath: path.resolve('.procharts-release-contract.json'),
    routesManifestPath: path.resolve('.next/routes-manifest.json'),
  };

  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index];
    const value = argv[index + 1];
    if (!value) {
      throw new Error(`${name || 'argument'} requires a value.`);
    }
    if (name === '--git-sha') options.gitSha = value;
    else if (name === '--output') options.outputPath = path.resolve(value);
    else if (name === '--routes-manifest') options.routesManifestPath = path.resolve(value);
    else throw new Error(`Unknown argument: ${name}`);
  }
  return options;
};

export const createReleaseContractFile = ({ gitSha, outputPath, routesManifestPath }) => {
  const contract = createReleaseContractFromRoutesManifest({
    gitSha,
    routesManifest: readRoutesManifest(routesManifestPath),
  });
  writeReleaseContract(outputPath, contract);
  return contract;
};

const isMain = process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  try {
    const contract = createReleaseContractFile(parseArguments(process.argv.slice(2)));
    process.stdout.write(`Created release contract for ${contract.gitSha}.\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'Release contract creation failed.'}\n`);
    process.exitCode = 1;
  }
}
