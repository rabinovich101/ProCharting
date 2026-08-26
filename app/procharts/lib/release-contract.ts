import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const RELEASE_CONTRACT_PATH = '/app/.procharts-release-contract.json';

const LOCAL_RELEASE_CONTRACT_FILENAME = '.procharts-release-contract.json';
const IMAGE_SERVER_PATH = '/app/app/procharts/server.js';
const MAX_CONTRACT_BYTES = 4 * 1024;
const GIT_SHA_PATTERN = /^[0-9a-f]{40}$/u;
const CONTRACT_KEYS = ['gitSha', 'schemaVersion', 'supabaseProxyTarget'] as const;

export interface ReleaseContract {
  readonly gitSha: string;
  readonly schemaVersion: 1;
  readonly supabaseProxyTarget: string;
}

export type ReleaseContractResolution =
  | {
      readonly contract: ReleaseContract;
      readonly ok: true;
      readonly source: 'fallback' | 'file';
    }
  | {
      readonly ok: false;
      readonly reason: 'invalid' | 'missing';
    };

interface ResolveReleaseContractOptions {
  readonly contractPath?: string;
  readonly environment?: NodeJS.ProcessEnv;
  readonly imageContractPath?: string;
  readonly imageRuntime?: boolean;
  readonly nodeEnv?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const canonicalProxyOrigin = (value: string): string | null => {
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

export const parseReleaseContract = (value: unknown): ReleaseContract | null => {
  if (!isRecord(value)) {
    return null;
  }

  const keys = Object.keys(value).sort();
  if (
    keys.length !== CONTRACT_KEYS.length ||
    !CONTRACT_KEYS.every((key, index) => keys[index] === key)
  ) {
    return null;
  }

  if (
    value.schemaVersion !== 1 ||
    typeof value.gitSha !== 'string' ||
    !GIT_SHA_PATTERN.test(value.gitSha) ||
    typeof value.supabaseProxyTarget !== 'string' ||
    canonicalProxyOrigin(value.supabaseProxyTarget) === null
  ) {
    return null;
  }

  return {
    gitSha: value.gitSha,
    schemaVersion: 1,
    supabaseProxyTarget: value.supabaseProxyTarget,
  };
};

const readContractFile = (contractPath: string): ReleaseContractResolution => {
  try {
    const serialized = readFileSync(contractPath, 'utf8');
    if (Buffer.byteLength(serialized, 'utf8') > MAX_CONTRACT_BYTES) {
      return { ok: false, reason: 'invalid' };
    }

    const contract = parseReleaseContract(JSON.parse(serialized) as unknown);
    return contract
      ? { contract, ok: true, source: 'file' }
      : { ok: false, reason: 'invalid' };
  } catch (error) {
    return error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT'
      ? { ok: false, reason: 'missing' }
      : { ok: false, reason: 'invalid' };
  }
};

const createDevelopmentFallback = (environment: NodeJS.ProcessEnv): ReleaseContractResolution => ({
  contract: {
    gitSha: environment.PROCHARTS_BUILD_SHA?.trim() || 'unknown',
    schemaVersion: 1,
    supabaseProxyTarget:
      environment.PROCHARTS_SUPABASE_PROXY_TARGET?.replace(/\/+$/u, '') ||
      'http://127.0.0.1:8000',
  },
  ok: true,
  source: 'fallback',
});

export const resolveReleaseContract = (
  options: ResolveReleaseContractOptions = {},
): ReleaseContractResolution => {
  const environment = options.environment ?? process.env;
  const nodeEnv = options.nodeEnv ?? environment.NODE_ENV;
  const imageContractPath = options.imageContractPath ?? RELEASE_CONTRACT_PATH;
  const imageResult = readContractFile(imageContractPath);

  // The packaged image artifact is authoritative even if a deployment mutates
  // NODE_ENV or points local tooling variables at another file. A present but
  // malformed image contract must never degrade into environment fallback.
  if (imageResult.ok || imageResult.reason === 'invalid') {
    return imageResult;
  }

  const imageRuntime = options.imageRuntime ?? existsSync(IMAGE_SERVER_PATH);
  if (imageRuntime) {
    return imageResult;
  }

  const localContractPath = options.contractPath ??
    (nodeEnv === 'production'
      ? undefined
      : environment.PROCHARTS_RELEASE_CONTRACT_PATH?.trim() ||
        path.join(process.cwd(), LOCAL_RELEASE_CONTRACT_FILENAME));
  if (localContractPath) {
    const localResult = readContractFile(localContractPath);
    if (localResult.ok || localResult.reason === 'invalid') {
      return localResult;
    }
  }

  return nodeEnv === 'production' ? imageResult : createDevelopmentFallback(environment);
};
