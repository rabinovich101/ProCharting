import { readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { open } from 'node:fs/promises';
import { request } from 'node:http';

export const SOURCE_BYTE_LIMIT = 262144;
export const SOURCE_LINE_LIMIT = 300;

export const SERVICE_DEFINITIONS = JSON.parse(
  readFileSync(new URL('../service-registry.json', import.meta.url), 'utf8'),
);

/** Only repository-owned Compose projects and explicit production names are eligible. */
export function matchesService(container, definition) {
  if ((container.Names ?? []).some((name) => definition.names?.includes(name.replace(/^\//, ''))))
    return true;
  const service = container.Labels?.['com.docker.compose.service'];
  const project = container.Labels?.['com.docker.compose.project'];
  return (
    definition.compose?.includes(service) &&
    [
      'procharting',
      'procharts',
      'market-data',
      'scanner',
      'data-quality',
      'observability',
    ].includes(project)
  );
}

/** Docker is a privileged boundary: this transport accepts exactly three read-only API shapes. */
export function readDocker(path, { signal, allowTruncation = false } = {}) {
  if (
    !/^\/containers\/json\?all=1$|^\/containers\/[a-f0-9]{64}\/json$|^\/containers\/[a-f0-9]{64}\/logs\?stdout=1&stderr=1&timestamps=1&tail=(300|150|75|25|1)&since=\d+$/.test(
      path,
    )
  ) {
    return Promise.reject(new Error('Unsupported Docker read'));
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let completed = false;
    const deadline = setTimeout(() => requestHandle.destroy(new Error('Source timeout')), 2000);
    const finish = (error, truncated = false) => {
      if (completed) return;
      completed = true;
      clearTimeout(deadline);
      if (error) reject(error);
      else resolve({ buffer: Buffer.concat(chunks), truncated });
    };
    const requestHandle = request(
      { socketPath: '/var/run/docker.sock', path, method: 'GET', signal },
      (response) => {
        if (response.statusCode !== 200) {
          finish(new Error('Docker source unavailable'));
          requestHandle.destroy();
          return;
        }
        response.on('data', (chunk) => {
          const remaining = SOURCE_BYTE_LIMIT - bytes;
          chunks.push(chunk.subarray(0, remaining));
          bytes += chunk.length;
          if (bytes >= SOURCE_BYTE_LIMIT) {
            finish(allowTruncation ? null : new Error('Source response too large'), true);
            requestHandle.destroy();
          }
        });
        response.on('end', () => finish(null));
        response.on('error', (error) => finish(error));
      },
    );
    requestHandle.on('error', (error) => finish(error));
    requestHandle.end();
  });
}

/** Retry a smaller tail when a byte cap is hit so a busy source keeps its newest events. */
export async function readRetainedDockerLogs(docker, identifier, since, signal) {
  let truncated = false;
  for (const tail of [300, 150, 75, 25, 1]) {
    const result = await docker(
      `/containers/${identifier}/logs?stdout=1&stderr=1&timestamps=1&tail=${tail}&since=${since}`,
      { signal, allowTruncation: true },
    );
    truncated ||= result.truncated;
    if (!result.truncated || tail === 1) return { ...result, truncated };
  }
  throw new Error('Retained logs unavailable');
}

/** Docker's non-TTY logs use 8-byte stream headers; preserve the stream's severity hint. */
export function decodeDockerLogs(buffer, isTty = false) {
  if (isTty) return [{ text: buffer.toString('utf8'), stream: 'stdout' }];
  const frames = [];
  for (let offset = 0; offset + 8 <= buffer.length; ) {
    const stream = buffer[offset] === 2 ? 'stderr' : 'stdout';
    const length = buffer.readUInt32BE(offset + 4);
    if (buffer[offset] > 2 || buffer[offset + 1] !== 0 || length > SOURCE_BYTE_LIMIT) break;
    const end = Math.min(offset + 8 + length, buffer.length);
    frames.push({ text: buffer.subarray(offset + 8, end).toString('utf8'), stream });
    offset += 8 + length;
  }
  return frames;
}

/** Reassemble split frames independently so stdout and stderr never corrupt one another. */
export function dockerLogLines(frames) {
  const pending = new Map();
  const lines = [];
  for (const { text, stream } of frames) {
    const parts = `${pending.get(stream) ?? ''}${text}`.split('\n');
    pending.set(stream, parts.pop());
    lines.push(...parts.filter(Boolean).map((line) => ({ line, stream })));
  }
  for (const [stream, line] of pending) if (line) lines.push({ line, stream });
  return lines;
}

export async function readAccessLog(path) {
  if (path !== '/host-caddy/procharts.log') throw new Error('Unsupported log file');
  const file = await open(path, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error('Log source is not a file');
    const start = Math.max(0, stat.size - SOURCE_BYTE_LIMIT);
    const buffer = Buffer.alloc(Math.min(stat.size, SOURCE_BYTE_LIMIT));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    let text = buffer.subarray(0, bytesRead).toString('utf8');
    if (start > 0) text = text.slice(text.indexOf('\n') + 1);
    const lines = text.split('\n').filter(Boolean);
    return {
      lines: lines.slice(-SOURCE_LINE_LIMIT),
      truncated: start > 0 || lines.length >= SOURCE_LINE_LIMIT,
    };
  } finally {
    await file.close();
  }
}

export async function readJournal(unit, since, signal) {
  if (!['caddy.service', 'cloudflared.service', 'redis-server.service'].includes(unit))
    throw new Error('Unsupported journal unit');
  const reads = await Promise.allSettled(
    ['/host-journal/persistent', '/host-journal/runtime'].map(
      (directory) =>
        new Promise((resolve, reject) => {
          execFile(
            'journalctl',
            [
              '--directory',
              directory,
              '--unit',
              unit,
              '--since',
              `@${since}`,
              '--lines',
              String(SOURCE_LINE_LIMIT),
              '--output=json',
              '--no-pager',
            ],
            {
              timeout: 2000,
              maxBuffer: SOURCE_BYTE_LIMIT,
              signal,
            },
            (error, stdout, stderr) =>
              error || /No journal files were found/i.test(stderr)
                ? reject(error ?? new Error('Journal files unavailable'))
                : resolve(stdout.split('\n').filter(Boolean)),
          );
        }),
    ),
  );
  const available = reads.filter((result) => result.status === 'fulfilled');
  if (!available.length) throw new Error('Host journal unavailable');
  const lines = available.flatMap((result) => result.value);
  return {
    lines: lines.slice(-SOURCE_LINE_LIMIT),
    truncated: lines.length >= SOURCE_LINE_LIMIT,
    unavailableDirectories: reads.length - available.length,
  };
}
