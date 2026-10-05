'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';

import type { CreateHealthTokenInput, HealthToken } from '@/lib/health-token-types';

import { useHealthTokens } from '../hooks/use-health-tokens';
import { formatHealthTimestamp } from './health-log-table';

import './health-dashboard.css';
import './health-tokens.css';

function getTokenStatus(token: HealthToken) {
  if (token.revokedAt) return { label: 'Revoked', tone: undefined };
  if (Date.parse(token.expiresAt) <= Date.now()) return { label: 'Expired', tone: 'warn' };
  return { label: 'Active', tone: 'good' };
}

export function HealthTokenDashboard() {
  const {
    tokens,
    createdToken,
    operation,
    error,
    hasExpiredSession,
    createToken,
    revokeToken,
    dismissSecret,
    refresh,
  } = useHealthTokens();
  const [name, setName] = useState('');
  const [expiresInDays, setExpiresInDays] = useState<CreateHealthTokenInput['expiresInDays']>(90);
  const [origin, setOrigin] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const [notice, setNotice] = useState('');
  const [pendingToken, setPendingToken] = useState<HealthToken | null>(null);
  const secretHeading = useRef<HTMLHeadingElement>(null);
  const revokeCancelButton = useRef<HTMLButtonElement>(null);
  const isBusy = operation !== null;
  const apiUrl = `${origin}/api/observability`;
  const environmentConfig = createdToken
    ? `PROCHARTS_HEALTH_URL=${apiUrl}\nPROCHARTS_HEALTH_TOKEN=${createdToken.secret}`
    : '';

  useEffect(() => setOrigin(window.location.origin), []);
  useEffect(() => {
    if (createdToken) secretHeading.current?.focus();
  }, [createdToken]);
  useEffect(() => {
    if (pendingToken) revokeCancelButton.current?.focus();
  }, [pendingToken]);

  async function handleTokenGenerate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCopyStatus('');
    setNotice('');
    if (await createToken({ name: name.trim(), expiresInDays })) setName('');
  }

  async function handleConfigurationCopy() {
    try {
      await navigator.clipboard.writeText(environmentConfig);
      setCopyStatus('Configuration copied.');
    } catch {
      setCopyStatus('Could not copy automatically. Select and copy the configuration above.');
    }
  }

  async function handleTokenRevoke() {
    if (!pendingToken) return;
    if (await revokeToken(pendingToken.id)) {
      setNotice(`${pendingToken.name} was revoked.`);
      setPendingToken(null);
    }
  }

  if (hasExpiredSession) {
    return (
      <section className="pc-health pc-health-logger">
        <div className="pc-health-state" data-tone="warn" role="alert">
          <strong>Admin session expired</strong>
          <p>Sign in again to manage API tokens.</p>
          <Link className="pc-health-control" href="/admin?next=%2Fadmin%2Fhealth%2Ftokens">
            Sign in to admin
          </Link>
        </div>
      </section>
    );
  }

  return (
    <div className="pc-health">
      <header className="pc-health-heading">
        <div>
          <h1>Health API tokens</h1>
          <p>
            Read-only access to service health and project logs. Each token has an expiry and can be
            revoked.
          </p>
        </div>
        <Link className="pc-health-control" href="/admin/health">
          Back to health
        </Link>
      </header>

      {error ? (
        <div className="pc-health-logger">
          <div className="pc-health-state" data-tone="danger" role="alert">
            <strong>Could not complete token request</strong>
            <p>{error}</p>
          </div>
        </div>
      ) : null}

      <section className="pc-health-logger" aria-labelledby="generate-token-title">
        <header className="pc-health-heading">
          <div>
            <h2 id="generate-token-title">Generate a token</h2>
            <p>Use a separate token for each client so you can revoke access independently.</p>
          </div>
          <span className="pc-health-pill" data-tone="info">
            Health and logs · read only
          </span>
        </header>
        <form
          className="pc-health-token-form"
          onSubmit={handleTokenGenerate}
          aria-busy={operation === 'create'}
        >
          <label>
            Token name
            <input
              className="pc-health-control"
              required
              maxLength={80}
              autoComplete="off"
              disabled={isBusy || Boolean(createdToken)}
              onChange={(event) => setName(event.target.value)}
              placeholder="Codex on my laptop"
              value={name}
            />
          </label>
          <label>
            Expires after
            <select
              className="pc-health-control"
              value={expiresInDays}
              disabled={isBusy || Boolean(createdToken)}
              onChange={(event) =>
                setExpiresInDays(
                  Number(event.target.value) as CreateHealthTokenInput['expiresInDays'],
                )
              }
            >
              <option value={30}>30 days</option>
              <option value={90}>90 days</option>
              <option value={365}>365 days</option>
            </select>
          </label>
          <button
            className="pc-health-control"
            type="submit"
            disabled={isBusy || !tokens || !name.trim() || Boolean(createdToken)}
          >
            {operation === 'create' ? 'Generating…' : 'Generate token'}
          </button>
        </form>
      </section>

      {createdToken ? (
        <section className="pc-health-logger" aria-labelledby="created-token-title">
          <header className="pc-health-heading">
            <div>
              <h2 id="created-token-title" ref={secretHeading} tabIndex={-1}>
                Copy your token now
              </h2>
              <p>
                The full token is shown only once. Save it in your client's .env file and keep it
                private.
              </p>
            </div>
          </header>
          <div className="pc-health-token-body">
            <pre className="pc-health-token-code" aria-label="Environment configuration">
              {environmentConfig}
            </pre>
            <div className="pc-health-actions">
              <button className="pc-health-control" onClick={handleConfigurationCopy} type="button">
                Copy .env configuration
              </button>
              <button className="pc-health-control" onClick={dismissSecret} type="button">
                I saved this token
              </button>
            </div>
            <p className="pc-health-note" role="status">
              {copyStatus || 'Save the displayed token before generating another.'}
            </p>
          </div>
        </section>
      ) : null}

      <section
        className="pc-health-logger"
        aria-labelledby="health-tokens-title"
        aria-busy={isBusy}
      >
        <header className="pc-health-heading">
          <div>
            <h2 id="health-tokens-title">Your tokens</h2>
            <p>Times are UTC. Full tokens cannot be retrieved after creation.</p>
          </div>
          <button className="pc-health-control" disabled={isBusy} onClick={refresh} type="button">
            {operation === 'load' ? 'Refreshing…' : 'Refresh tokens'}
          </button>
        </header>
        {tokens?.length ? (
          <div
            className="pc-health-table-scroll"
            tabIndex={0}
            role="region"
            aria-label="Token list"
          >
            <table className="pc-health-table pc-health-token-table" aria-label="Health API tokens">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Status</th>
                  <th scope="col">Created (UTC)</th>
                  <th scope="col">Expires (UTC)</th>
                  <th scope="col">Last used (UTC)</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {tokens.map((token) => {
                  const status = getTokenStatus(token);
                  return (
                    <tr key={token.id}>
                      <td>
                        <strong>{token.name}</strong>
                        <code>{token.prefix}…</code>
                      </td>
                      <td>
                        <span className="pc-health-pill" data-tone={status.tone}>
                          {status.label}
                        </span>
                      </td>
                      <td>
                        <time dateTime={token.createdAt}>
                          {formatHealthTimestamp(token.createdAt)}
                        </time>
                      </td>
                      <td>
                        <time dateTime={token.expiresAt}>
                          {formatHealthTimestamp(token.expiresAt)}
                        </time>
                      </td>
                      <td>
                        {token.lastUsedAt ? (
                          <time dateTime={token.lastUsedAt}>
                            {formatHealthTimestamp(token.lastUsedAt)}
                          </time>
                        ) : (
                          'Never'
                        )}
                      </td>
                      <td>
                        {status.label === 'Active' ? (
                          <button
                            className="pc-health-control"
                            aria-label={`Revoke ${token.name}`}
                            disabled={isBusy}
                            onClick={() => {
                              setPendingToken(token);
                              setNotice('');
                            }}
                            type="button"
                          >
                            Revoke
                          </button>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : !tokens && operation === 'load' ? (
          <div className="pc-health-state" role="status">
            <strong>Loading tokens</strong>
            <p>Reading your saved token list.</p>
          </div>
        ) : tokens ? (
          <div className="pc-health-state" role="status">
            <strong>No tokens yet</strong>
            <p>Generate a token above to connect a client.</p>
          </div>
        ) : null}
        {pendingToken ? (
          <div
            className="pc-health-state pc-health-token-confirm"
            data-tone="warn"
            role="group"
            aria-labelledby="revoke-token-title"
          >
            <strong id="revoke-token-title">Revoke {pendingToken.name}?</strong>
            <p>Clients using this token will immediately lose access.</p>
            <div className="pc-health-actions">
              <button
                className="pc-health-control"
                disabled={isBusy}
                onClick={handleTokenRevoke}
                type="button"
              >
                {operation === 'revoke' ? 'Revoking…' : 'Confirm revoke'}
              </button>
              <button
                className="pc-health-control"
                disabled={isBusy}
                onClick={() => setPendingToken(null)}
                ref={revokeCancelButton}
                type="button"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : null}
        {notice ? (
          <div className="pc-health-state" role="status">
            {notice}
          </div>
        ) : null}
      </section>

      <section className="pc-health-logger" aria-labelledby="health-client-title">
        <header className="pc-health-heading">
          <div>
            <h2 id="health-client-title">Connect a client</h2>
            <p>The same token works with the HTTP API and MCP.</p>
          </div>
        </header>
        <div className="pc-health-token-body">
          <p className="pc-health-note">Send the token in the Authorization: Bearer header.</p>
          <pre className="pc-health-token-code">
            {
              'curl --fail --header "Authorization: Bearer $PROCHARTS_HEALTH_TOKEN" "$PROCHARTS_HEALTH_URL"'
            }
          </pre>
          <p className="pc-health-note">MCP endpoint</p>
          <pre className="pc-health-token-code">{apiUrl}/mcp</pre>
          <p className="pc-health-note">
            Configure your MCP client's bearer token from PROCHARTS_HEALTH_TOKEN.
          </p>
        </div>
      </section>
    </div>
  );
}
