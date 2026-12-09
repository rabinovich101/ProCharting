import { connect as connectTcp } from 'node:net';
import { connect as connectTls } from 'node:tls';

/** The caller supplies deployment-owned targets, never browser query parameters. Redirects fail closed. */
export async function probeHttp(url, signal) {
  try {
    const response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
    });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

/** Deployment-owned URLs only. Response bytes and time are bounded even for streaming bodies. */
export async function readProbe(
  url,
  {
    signal,
    fetchImpl = fetch,
    method = 'GET',
    body,
    timeoutMs = 8000,
    maxBytes = 262144,
    format = 'json',
    headers = {},
  } = {},
) {
  const signals = [AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])];
  const response = await fetchImpl(url, {
    method,
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.any(signals),
    headers: {
      ...headers,
      Accept: format === 'json' ? 'application/json' : 'text/plain',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status}`);
  }
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw new Error('Response exceeds probe byte limit');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Empty response');
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) throw new Error('Response exceeds probe byte limit');
      chunks.push(Buffer.from(chunk.value));
    }
  } finally {
    await reader.cancel();
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return format === 'json' ? JSON.parse(text) : text;
}

/** Reject credentials and base paths so diagnostic suffixes cannot change the destination. */
export function diagnosticUrl(origin, path) {
  try {
    const url = new URL(origin);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash
    )
      return null;
    return new URL(path, url).href;
  } catch {
    return null;
  }
}

export function appHealthUrl(name) {
  if (!/^(procharts-app-(blue|green)|(?:procharting|procharts)-procharting-\d+)$/.test(name))
    return null;
  return `http://${name}:3000/api/health`;
}

/**
 * A registry readiness URL is plain HTTP to one of the service's own container names, so an
 * inventory edit cannot point the collector at another host or carry credentials.
 */
export function serviceReadinessUrl(definition) {
  const value = definition?.readinessUrl;
  if (typeof value !== 'string' || /[?#]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'http:' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !definition.names?.includes(url.hostname)
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

export function publicHealthUrl(origin) {
  try {
    const url = new URL(origin);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash
    )
      return null;
    return new URL('/api/health', url).href;
  } catch {
    return null;
  }
}

function encodeCommand(parts) {
  return `*${parts.length}\r\n${parts.map((part) => `$${Buffer.byteLength(part)}\r\n${part}\r\n`).join('')}`;
}

/** A single PING, authenticated when the URL carries credentials, checks the deployment-configured Redis without reading stored values. */
export function probeRedis(address, signal) {
  let url;
  try {
    url = new URL(address);
    if (!['redis:', 'rediss:'].includes(url.protocol)) return Promise.resolve(false);
  } catch {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    let settled = false;
    let response = '';
    const options = { host: url.hostname, port: Number(url.port || 6379), signal };
    const connection = url.protocol === 'rediss:' ? connectTls(options) : connectTcp(options);
    const timer = setTimeout(() => finish(false), 2000);
    const finish = (healthy) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      connection.destroy();
      resolve(healthy);
    };
    connection.on(url.protocol === 'rediss:' ? 'secureConnect' : 'connect', () => {
      try {
        if (url.password) {
          const credentials = url.username
            ? [decodeURIComponent(url.username), decodeURIComponent(url.password)]
            : [decodeURIComponent(url.password)];
          connection.write(encodeCommand(['AUTH', ...credentials]));
        }
        connection.write(encodeCommand(['PING']));
      } catch {
        finish(false);
      }
    });
    connection.on('data', (chunk) => {
      response += chunk.toString('utf8');
      if (response.length > 1024 || response.startsWith('-')) finish(false);
      else if (response.includes('+PONG\r\n')) finish(true);
    });
    connection.on('error', () => finish(false));
    connection.on('end', () => finish(false));
  });
}
