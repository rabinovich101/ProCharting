import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  PYTHON_BACKTEST_ENGINE_VERSION,
  PYTHON_MAX_SOURCE_CHARS,
  PythonRunnerClient,
  PythonRunnerUnavailableError,
  PythonStrategyValidationError,
} from '../src/python-runner.ts';

const validProScript = `strategy "Python EMA"
initial_capital = 10000
fast = ema(close, 12)
slow = ema(close, 26)
enter long when crossover(fast, slow)
exit long when crossunder(fast, slow)`;

test('Python runner client accepts only the pinned AST runtime and recompiles lowered source', async () => {
  let requestUrl = '';
  let requestBody = '';
  let requestRedirect: RequestRedirect | undefined;
  const client = new PythonRunnerClient('http://python-runner:8090/base', {
    fetch: async (input, init) => {
      requestUrl = String(input);
      requestBody = String(init?.body);
      requestRedirect = init?.redirect;
      return Response.json({
        runtimeVersion: 'python-ast-v1',
        proscriptSource: validProScript,
      });
    },
  });

  const program = await client.compile('from procharting import strategy');
  assert.equal(client.engineVersion, PYTHON_BACKTEST_ENGINE_VERSION);
  assert.equal(requestUrl, 'http://python-runner:8090/compile');
  assert.deepEqual(JSON.parse(requestBody), { source: 'from procharting import strategy' });
  assert.equal(requestRedirect, 'error');
  assert.equal(program.title, 'Python EMA');
});

test('Python runner readiness uses a cheap pinned GET health check and fails closed', async () => {
  let requestUrl = '';
  let requestMethod = '';
  let requestBody: BodyInit | null | undefined;
  const readyClient = new PythonRunnerClient('http://python-runner:8090', {
    fetch: async (input, init) => {
      requestUrl = String(input);
      requestMethod = init?.method ?? '';
      requestBody = init?.body;
      return Response.json({
        status: 'ok',
        runtimeVersion: 'python-ast-v1',
        execution: 'ast-only',
      });
    },
  });
  assert.equal(await readyClient.health(), true);
  assert.equal(requestUrl, 'http://python-runner:8090/health');
  assert.equal(requestMethod, 'GET');
  assert.equal(requestBody, undefined);

  const incompatibleClient = new PythonRunnerClient('http://python-runner:8090', {
    fetch: async () =>
      Response.json({ status: 'ok', runtimeVersion: 'python-exec-v1', execution: 'ast-only' }),
  });
  assert.equal(await incompatibleClient.health(), false);

  const consumingClient = new PythonRunnerClient('http://python-runner:8090', {
    fetch: async () =>
      Response.json({
        runtimeVersion: 'python-ast-v1',
        proscriptSource: validProScript,
      }),
  });
  assert.equal(await consumingClient.health(), false);
});

test('Python runner client preserves bounded compiler diagnostics', async () => {
  const client = new PythonRunnerClient('http://python-runner:8090', {
    fetch: async () =>
      Response.json(
        {
          runtimeVersion: 'python-ast-v1',
          error: 'Only approved procharting imports are allowed.',
          line: 2,
          column: 4,
        },
        { status: 400 },
      ),
  });

  await assert.rejects(
    client.compile('import os'),
    (error: unknown) =>
      error instanceof PythonStrategyValidationError &&
      error.message === 'Line 2, column 4: Only approved procharting imports are allowed.',
  );
});

test('Python runner client rejects incompatible, malformed, and non-compiling responses', async (t) => {
  const cases: Array<[string, () => Promise<Response>]> = [
    [
      'runtime version',
      async () =>
        Response.json({ runtimeVersion: 'python-exec-v1', proscriptSource: validProScript }),
    ],
    ['JSON', async () => new Response('{', { status: 200 })],
    [
      'payload',
      async () => Response.json({ runtimeVersion: 'python-ast-v1', proscriptSource: '' }),
    ],
    [
      'lowered source',
      async () =>
        Response.json({
          runtimeVersion: 'python-ast-v1',
          proscriptSource: 'strategy "broken"',
        }),
    ],
  ];

  for (const [label, response] of cases) {
    await t.test(label, async () => {
      const client = new PythonRunnerClient('http://python-runner:8090', {
        fetch: response,
      });
      if (label === 'lowered source') {
        await assert.rejects(client.compile('source'), PythonRunnerUnavailableError);
      } else {
        await assert.rejects(client.compile('source'), PythonRunnerUnavailableError);
      }
    });
  }
});

test('Python runner client bounds outages with an abort timeout', async () => {
  const client = new PythonRunnerClient('http://python-runner:8090', {
    timeoutMs: 100,
    fetch: async (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      }),
  });

  await assert.rejects(
    client.compile('source'),
    (error: unknown) =>
      error instanceof PythonRunnerUnavailableError && error.message.includes('timed out'),
  );
});

test('Python runner client rejects oversized responses before parsing them', async () => {
  const client = new PythonRunnerClient('http://python-runner:8090', {
    fetch: async () =>
      new Response('x'.repeat(100_001), { headers: { 'content-type': 'application/json' } }),
  });
  await assert.rejects(
    client.compile('source'),
    (error: unknown) =>
      error instanceof PythonRunnerUnavailableError && error.message.includes('too large'),
  );
});

test('Python runner client rejects non-JSON and redirected responses', async (t) => {
  await t.test('content type', async () => {
    const client = new PythonRunnerClient('http://python-runner:8090', {
      fetch: async () => new Response('{}', { headers: { 'content-type': 'text/plain' } }),
    });
    await assert.rejects(client.compile('source'), PythonRunnerUnavailableError);
  });

  await t.test('redirect', async () => {
    const response = Response.json({ runtimeVersion: 'python-ast-v1' });
    Object.defineProperty(response, 'redirected', { value: true });
    const client = new PythonRunnerClient('http://python-runner:8090', {
      fetch: async () => response,
    });
    await assert.rejects(client.compile('source'), PythonRunnerUnavailableError);
  });
});

test('Python runner client rejects configured URLs containing credentials', () => {
  assert.throws(
    () => new PythonRunnerClient('http://user:secret@python-runner:8090'),
    PythonRunnerUnavailableError,
  );
});

test('Python runner client requires the pinned runtime on validation failures', async () => {
  const client = new PythonRunnerClient('http://python-runner:8090', {
    fetch: async () =>
      Response.json(
        { error: 'A diagnostic from an unpinned dependency.', line: 1 },
        { status: 400 },
      ),
  });
  await assert.rejects(client.compile('source'), PythonRunnerUnavailableError);
});

test('Python runner client compiles over a Unix-domain HTTP socket', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'procharting-python-runner-'));
  const socketPath = join(directory, 'compiler.sock');
  const server = createServer((request, response) => {
    if (request.method === 'GET') {
      assert.equal(request.url, '/health');
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          status: 'ok',
          runtimeVersion: 'python-ast-v1',
          execution: 'ast-only',
        }),
      );
      return;
    }
    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/compile');
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      assert.deepEqual(JSON.parse(body), { source: 'canonical Python source' });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({ runtimeVersion: 'python-ast-v1', proscriptSource: validProScript }),
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    await rm(directory, { recursive: true, force: true });
  });

  const client = new PythonRunnerClient({ socketPath }, { timeoutMs: 2_000 });
  assert.equal(await client.health(), true);
  const program = await client.compile('canonical Python source');
  assert.equal(program.title, 'Python EMA');
});

test('Python runner client rejects unsafe Unix socket paths', () => {
  assert.throws(
    () => new PythonRunnerClient({ socketPath: 'relative/compiler.sock' }),
    PythonRunnerUnavailableError,
  );
});

test('Python runner client rejects oversized source without contacting the service', async () => {
  let requested = false;
  const client = new PythonRunnerClient('http://python-runner:8090', {
    fetch: async () => {
      requested = true;
      return Response.json({});
    },
  });
  await assert.rejects(
    client.compile('x'.repeat(PYTHON_MAX_SOURCE_CHARS + 1)),
    PythonStrategyValidationError,
  );
  assert.equal(requested, false);
});

const validProScriptIndicator = `indicator "Python ribbon"
overlay = true
fast = ema(close, 9)
slow = ema(close, 21)
plot fast
plot slow`;

test('Python runner client lowers an indicator on its own route', async () => {
  let requestUrl = '';
  let requestBody = '';
  const client = new PythonRunnerClient('http://python-runner:8090/base', {
    fetch: async (input, init) => {
      requestUrl = String(input);
      requestBody = String(init?.body);
      return Response.json({
        runtimeVersion: 'python-ast-v1',
        proscriptSource: validProScriptIndicator,
      });
    },
  });

  const program = await client.compileIndicator('from procharting import indicator');
  assert.equal(requestUrl, 'http://python-runner:8090/compile/indicator');
  assert.deepEqual(JSON.parse(requestBody), { source: 'from procharting import indicator' });
  assert.equal(program.title, 'Python ribbon');
  assert.equal(program.pane, 'price');
  assert.equal(program.plots.length, 2);
});

test('Python runner client rejects lowered indicator source that is not an indicator', async () => {
  const client = new PythonRunnerClient('http://python-runner:8090', {
    fetch: async () =>
      Response.json({ runtimeVersion: 'python-ast-v1', proscriptSource: validProScript }),
  });

  await assert.rejects(
    client.compileIndicator('from procharting import indicator'),
    (error: unknown) =>
      error instanceof PythonRunnerUnavailableError &&
      error.message.includes('invalid lowered source'),
  );
});

test('Python runner client surfaces an indicator source error as a validation error', async () => {
  const client = new PythonRunnerClient('http://python-runner:8090', {
    fetch: async () =>
      Response.json(
        {
          runtimeVersion: 'python-ast-v1',
          error: 'Add at least one plot() statement.',
          line: null,
          column: null,
        },
        { status: 400 },
      ),
  });

  await assert.rejects(
    client.compileIndicator('from procharting import indicator'),
    (error: unknown) =>
      error instanceof PythonStrategyValidationError &&
      error.message === 'Add at least one plot() statement.',
  );
});

test('Python runner client reaches the indicator route over the Unix socket too', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'python-runner-indicator-'));
  const socketPath = join(directory, 'compiler.sock');
  const paths: string[] = [];
  const server = createServer((request, response) => {
    paths.push(request.url ?? '');
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        runtimeVersion: 'python-ast-v1',
        proscriptSource: validProScriptIndicator,
      }),
    );
  });

  try {
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    const client = new PythonRunnerClient({ socketPath });
    const program = await client.compileIndicator('from procharting import indicator');
    assert.deepEqual(paths, ['/compile/indicator']);
    assert.equal(program.title, 'Python ribbon');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { force: true, recursive: true });
  }
});
