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

export function appHealthUrl(name) {
  if (!/^(procharts-app-(blue|green)|(?:procharting|procharts)-procharting-\d+)$/.test(name))
    return null;
  return `http://${name}:3000/api/health`;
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

/** A single authenticated PING checks the deployment-configured Redis without reading stored values. */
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
