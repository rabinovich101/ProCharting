'use client';

import { useCallback, useEffect, useState } from 'react';

import { readApiErrorMessage } from '@/lib/api-error';
import type {
  CreatedHealthToken,
  CreateHealthTokenInput,
  HealthToken,
} from '@/lib/health-token-types';

class HealthTokenRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function requestHealthTokens<Result>(
  method: 'GET' | 'POST' | 'DELETE',
  body?: CreateHealthTokenInput | { id: string },
  signal?: AbortSignal,
): Promise<Result> {
  const response = await fetch('/admin/health/tokens/data', {
    method,
    cache: 'no-store',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  if (response.status === 401 || response.redirected) {
    throw new HealthTokenRequestError('Admin session expired.', 401);
  }
  if (!response.ok) {
    const result: unknown = await response.json().catch(() => null);
    throw new HealthTokenRequestError(
      readApiErrorMessage(result, 'The token request failed. Try again.'),
      response.status,
    );
  }
  return response.json();
}

export function useHealthTokens() {
  const [tokens, setTokens] = useState<HealthToken[] | null>(null);
  const [createdToken, setCreatedToken] = useState<CreatedHealthToken | null>(null);
  const [operation, setOperation] = useState<'load' | 'create' | 'revoke' | null>('load');
  const [error, setError] = useState<string | null>(null);
  const [hasExpiredSession, setHasExpiredSession] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);

  const reportError = useCallback((requestError: unknown) => {
    if (requestError instanceof HealthTokenRequestError && requestError.status === 401) {
      setHasExpiredSession(true);
      setTokens(null);
      setCreatedToken(null);
      return;
    }
    setError(
      requestError instanceof HealthTokenRequestError
        ? requestError.message
        : 'The token request failed. Check your connection and try again.',
    );
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setOperation('load');
    void requestHealthTokens<{ tokens: HealthToken[] }>('GET', undefined, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setTokens(result.tokens);
        setError(null);
      })
      .catch((requestError: unknown) => {
        if (!controller.signal.aborted) reportError(requestError);
      })
      .finally(() => {
        if (!controller.signal.aborted) setOperation(null);
      });
    return () => controller.abort();
  }, [refreshVersion, reportError]);

  async function createToken(input: CreateHealthTokenInput) {
    if (operation || createdToken || hasExpiredSession) return false;
    setOperation('create');
    setError(null);
    try {
      const result = await requestHealthTokens<CreatedHealthToken>('POST', input);
      setCreatedToken(result);
      setTokens((previous) => [result.token, ...(previous ?? [])]);
      return true;
    } catch (requestError) {
      reportError(requestError);
      return false;
    } finally {
      setOperation(null);
    }
  }

  async function revokeToken(id: string) {
    if (operation || hasExpiredSession) return false;
    setOperation('revoke');
    setError(null);
    try {
      const result = await requestHealthTokens<{ token: HealthToken }>('DELETE', { id });
      setTokens(
        (previous) => previous?.map((token) => (token.id === id ? result.token : token)) ?? null,
      );
      setCreatedToken((previous) => (previous?.token.id === id ? null : previous));
      return true;
    } catch (requestError) {
      reportError(requestError);
      return false;
    } finally {
      setOperation(null);
    }
  }

  return {
    tokens,
    createdToken,
    operation,
    error,
    hasExpiredSession,
    createToken,
    revokeToken,
    dismissSecret: () => setCreatedToken(null),
    refresh: () => {
      if (operation || hasExpiredSession) return;
      setOperation('load');
      setRefreshVersion((version) => version + 1);
    },
  };
}
