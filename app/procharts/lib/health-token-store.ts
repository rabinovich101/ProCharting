import { createHash, randomBytes, randomUUID } from 'node:crypto';

import type {
  CreatedHealthToken,
  CreateHealthTokenInput,
  HealthToken,
} from './health-token-types.ts';

export interface HealthTokenStoreConfig {
  supabaseUrl: string;
  serviceRoleKey: string;
}

interface HealthTokenStoreOptions {
  resolveConfig: () => HealthTokenStoreConfig | null;
  fetcher?: typeof fetch;
  now?: () => number;
}

export class HealthTokenStoreUnavailableError extends Error {
  constructor() {
    super('Token storage is unavailable.');
    this.name = 'HealthTokenStoreUnavailableError';
  }
}

const TOKEN_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const TOKEN_PATTERN = /^pch_([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/u;
const PUBLIC_COLUMNS = 'id,name,prefix,created_at,expires_at,last_used_at,revoked_at';
const STORE_TIMEOUT_MS = 5_000;
const DAY_MS = 24 * 60 * 60 * 1_000;

export const isHealthTokenId = (value: unknown): value is string =>
  typeof value === 'string' && TOKEN_ID_PATTERN.test(value);

/** Returns null for invalid names or expiry choices; names are stored without surrounding whitespace. */
export const parseCreateHealthTokenInput = (value: unknown): CreateHealthTokenInput | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const expiresInDays = input.expiresInDays;
  if (
    name.length === 0 ||
    name.length > 80 ||
    Array.from(name).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) ||
    (expiresInDays !== 30 && expiresInDays !== 90 && expiresInDays !== 365)
  ) {
    return null;
  }
  return { name, expiresInDays };
};

const isTimestamp = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(Date.parse(value));

const toPublicToken = (value: unknown): HealthToken => {
  if (!value || typeof value !== 'object') throw new HealthTokenStoreUnavailableError();
  const row = value as Record<string, unknown>;
  if (
    !isHealthTokenId(row.id) ||
    typeof row.name !== 'string' ||
    typeof row.prefix !== 'string' ||
    !isTimestamp(row.created_at) ||
    !isTimestamp(row.expires_at) ||
    (row.last_used_at !== null && !isTimestamp(row.last_used_at)) ||
    (row.revoked_at !== null && !isTimestamp(row.revoked_at))
  ) {
    throw new HealthTokenStoreUnavailableError();
  }
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  };
};

/**
 * Uses the shared durable database without caching authorization decisions.
 * Store failures throw a fixed message so upstream credentials and database details stay private.
 */
export const createHealthTokenStore = (options: HealthTokenStoreOptions) => {
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? Date.now;

  const requestRows = async (
    method: 'GET' | 'POST' | 'PATCH',
    parameters: Record<string, string>,
    body?: unknown,
  ): Promise<unknown[]> => {
    const config = options.resolveConfig();
    if (!config) throw new HealthTokenStoreUnavailableError();
    try {
      const url = new URL(`${config.supabaseUrl.replace(/\/+$/u, '')}/rest/v1/health_api_tokens`);
      url.search = new URLSearchParams(parameters).toString();
      const response = await fetcher(url, {
        method,
        headers: {
          apikey: config.serviceRoleKey,
          Authorization: `Bearer ${config.serviceRoleKey}`,
          'Content-Type': 'application/json',
          Prefer: 'return=representation',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(STORE_TIMEOUT_MS),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new HealthTokenStoreUnavailableError();
      }
      const rows: unknown = await response.json();
      if (!Array.isArray(rows)) throw new HealthTokenStoreUnavailableError();
      return rows;
    } catch {
      throw new HealthTokenStoreUnavailableError();
    }
  };

  return {
    list: async (): Promise<HealthToken[]> => {
      // PostgREST caps each response; page through all metadata so older tokens remain manageable.
      const tokens: HealthToken[] = [];
      const pageSize = 100;
      for (let offset = 0; ; offset += pageSize) {
        const rows = await requestRows('GET', {
          select: PUBLIC_COLUMNS,
          order: 'created_at.desc,id.desc',
          limit: String(pageSize),
          offset: String(offset),
        });
        tokens.push(...rows.map(toPublicToken));
        if (rows.length < pageSize) return tokens;
      }
    },
    create: async (input: CreateHealthTokenInput): Promise<CreatedHealthToken> => {
      const validated = parseCreateHealthTokenInput(input);
      if (!validated) throw new Error('Invalid token name or expiry.');
      const id = randomUUID();
      const secret = `pch_${id}.${randomBytes(32).toString('base64url')}`;
      const createdAt = now();
      const rows = await requestRows(
        'POST',
        { select: PUBLIC_COLUMNS },
        {
          id,
          name: validated.name,
          prefix: `pch_${id.slice(0, 8)}`,
          token_hash: createHash('sha256').update(secret).digest('hex'),
          created_at: new Date(createdAt).toISOString(),
          expires_at: new Date(createdAt + validated.expiresInDays * DAY_MS).toISOString(),
        },
      );
      if (rows.length !== 1) throw new HealthTokenStoreUnavailableError();
      return { token: toPublicToken(rows[0]), secret };
    },
    revoke: async (id: string): Promise<HealthToken | null> => {
      if (!isHealthTokenId(id)) return null;
      const parameters = { id: `eq.${id}`, select: PUBLIC_COLUMNS };
      const rows = await requestRows(
        'PATCH',
        { ...parameters, revoked_at: 'is.null' },
        {
          revoked_at: new Date(now()).toISOString(),
        },
      );
      if (rows.length === 1) return toPublicToken(rows[0]);
      const existing = await requestRows('GET', parameters);
      return existing.length === 1 ? toPublicToken(existing[0]) : null;
    },
    authenticate: async (secret: string): Promise<string | null> => {
      const match = TOKEN_PATTERN.exec(secret);
      if (!match || !isHealthTokenId(match[1])) return null;
      const timestamp = new Date(now()).toISOString();
      // The conditional write checks revocation and expiry on every request across all replicas.
      const rows = await requestRows(
        'PATCH',
        {
          id: `eq.${match[1]}`,
          token_hash: `eq.${createHash('sha256').update(secret).digest('hex')}`,
          revoked_at: 'is.null',
          expires_at: `gt.${timestamp}`,
          select: 'id',
        },
        { last_used_at: timestamp },
      );
      if (rows.length !== 1 || !rows[0] || typeof rows[0] !== 'object') return null;
      const row = rows[0] as Record<string, unknown>;
      return row.id === match[1] ? row.id : null;
    },
  };
};
