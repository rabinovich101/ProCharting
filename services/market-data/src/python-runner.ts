import { Buffer } from 'node:buffer';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { isAbsolute } from 'node:path';

import {
  compileProScript,
  compileProScriptIndicator,
  type CompiledProScript,
  type CompiledProScriptIndicator,
} from '../../../packages/proscript/src/index.ts';

export const PYTHON_RUNTIME_VERSION = 'python-ast-v1';
export const PYTHON_BACKTEST_ENGINE_VERSION = `${PYTHON_RUNTIME_VERSION}+proscript-v2`;
export const PYTHON_MAX_SOURCE_CHARS = 20_000;

const MAX_RESPONSE_BYTES = 100_000;
const MAX_UNIX_SOCKET_PATH_BYTES = 100;

type FetchLike = typeof fetch;
type HttpRequestLike = typeof httpRequest;

/** Route on the AST-only runner, one per program kind it lowers. */
type CompilePath = '/compile' | '/compile/indicator';

export class PythonStrategyValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PythonStrategyValidationError';
  }
}

export class PythonRunnerUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PythonRunnerUnavailableError';
  }
}

export interface PythonStrategyCompiler {
  readonly engineVersion: typeof PYTHON_BACKTEST_ENGINE_VERSION;
  compile(source: string): Promise<CompiledProScript>;
  health?(): Promise<boolean>;
}

/**
 * The indicator half of the same runner. Kept separate from
 * `PythonStrategyCompiler` because the backtest path has no use for it and
 * should not have to stub it.
 */
export interface PythonIndicatorCompiler {
  compileIndicator(source: string): Promise<CompiledProScriptIndicator>;
}

export type PythonRunnerEndpoint = string | { socketPath: string };

export interface PythonRunnerClientOptions {
  fetch?: FetchLike;
  httpRequest?: HttpRequestLike;
  timeoutMs?: number;
}

interface RunnerResponse {
  status: number;
  text: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const contentTypeIsJson = (value: string | null): boolean =>
  value?.split(';', 1)[0]?.trim().toLowerCase() === 'application/json';

const responseHeaderValues = (response: IncomingMessage, wantedName: string): string[] => {
  const values: string[] = [];
  for (let index = 0; index < response.rawHeaders.length; index += 2) {
    if (response.rawHeaders[index]?.toLowerCase() === wantedName) {
      values.push(response.rawHeaders[index + 1] ?? '');
    }
  }
  return values;
};

const readBoundedFetchText = async (response: Response): Promise<string> => {
  const contentLength = response.headers.get('content-length');
  if (contentLength && /^\d+$/.test(contentLength) && BigInt(contentLength) > MAX_RESPONSE_BYTES) {
    throw new PythonRunnerUnavailableError('Python source validation response was too large.');
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {});
      throw new PythonRunnerUnavailableError('Python source validation response was too large.');
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
};

const validationMessage = (payload: Record<string, unknown>): string => {
  const detail = typeof payload.error === 'string' ? payload.error : 'Invalid Python strategy.';
  const line =
    Number.isInteger(payload.line) && Number(payload.line) > 0 ? Number(payload.line) : null;
  const column =
    Number.isInteger(payload.column) && Number(payload.column) > 0 ? Number(payload.column) : null;
  if (line === null) return detail;
  return column === null ? `Line ${line}: ${detail}` : `Line ${line}, column ${column}: ${detail}`;
};

export class PythonRunnerClient implements PythonStrategyCompiler, PythonIndicatorCompiler {
  readonly engineVersion = PYTHON_BACKTEST_ENGINE_VERSION;

  private readonly baseUrl: URL | null;
  private readonly healthUrl: URL | null;
  private readonly socketPath: string | null;
  private readonly fetchImpl: FetchLike;
  private readonly httpRequestImpl: HttpRequestLike;
  private readonly timeoutMs: number;

  constructor(endpoint: PythonRunnerEndpoint, options: PythonRunnerClientOptions = {}) {
    if (typeof endpoint === 'string') {
      let url: URL;
      try {
        url = new URL(endpoint);
      } catch (error) {
        throw new PythonRunnerUnavailableError('Python runner URL is invalid.', { cause: error });
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new PythonRunnerUnavailableError('Python runner URL must use HTTP or HTTPS.');
      }
      if (url.username || url.password) {
        throw new PythonRunnerUnavailableError('Python runner URL must not contain credentials.');
      }
      this.baseUrl = url;
      this.healthUrl = new URL('/health', url);
      this.socketPath = null;
    } else {
      const socketPath = endpoint.socketPath;
      if (
        typeof socketPath !== 'string' ||
        socketPath.trim() !== socketPath ||
        !isAbsolute(socketPath) ||
        socketPath.includes('\0') ||
        Buffer.byteLength(socketPath, 'utf8') > MAX_UNIX_SOCKET_PATH_BYTES
      ) {
        throw new PythonRunnerUnavailableError(
          'Python runner socket path must be an absolute portable Unix socket path.',
        );
      }
      this.baseUrl = null;
      this.healthUrl = null;
      this.socketPath = socketPath;
    }
    this.fetchImpl = options.fetch ?? fetch;
    this.httpRequestImpl = options.httpRequest ?? httpRequest;
    this.timeoutMs = Math.max(100, Math.min(10_000, Math.floor(options.timeoutMs ?? 2_000)));
  }

  async health(): Promise<boolean> {
    try {
      const response = this.socketPath
        ? await this.requestOverUnixSocket('/health', 'GET')
        : await this.requestWithFetch(this.healthUrl!, 'GET');
      const payload: unknown = JSON.parse(response.text);
      return (
        response.status === 200 &&
        isRecord(payload) &&
        payload.status === 'ok' &&
        payload.runtimeVersion === PYTHON_RUNTIME_VERSION &&
        payload.execution === 'ast-only'
      );
    } catch {
      return false;
    }
  }

  async compile(source: string): Promise<CompiledProScript> {
    const lowered = await this.lower('/compile', source);
    try {
      return compileProScript(lowered);
    } catch (error) {
      throw new PythonRunnerUnavailableError(
        'Python strategy validation returned invalid lowered source.',
        { cause: error },
      );
    }
  }

  async compileIndicator(source: string): Promise<CompiledProScriptIndicator> {
    const lowered = await this.lower('/compile/indicator', source);
    try {
      return compileProScriptIndicator(lowered);
    } catch (error) {
      throw new PythonRunnerUnavailableError(
        'Python indicator validation returned invalid lowered source.',
        { cause: error },
      );
    }
  }

  /** Post source to one runner route and return the ProScript it lowered to. */
  private async lower(path: CompilePath, source: string): Promise<string> {
    if (source.length > PYTHON_MAX_SOURCE_CHARS) {
      throw new PythonStrategyValidationError(
        `Source is limited to ${PYTHON_MAX_SOURCE_CHARS.toLocaleString('en-US')} characters.`,
      );
    }

    const response = this.socketPath
      ? await this.requestOverUnixSocket(path, 'POST', source)
      : await this.requestWithFetch(new URL(path, this.baseUrl!), 'POST', source);

    let payload: unknown;
    try {
      payload = JSON.parse(response.text);
    } catch (error) {
      throw new PythonRunnerUnavailableError('Python source validation returned invalid JSON.', {
        cause: error,
      });
    }
    if (!isRecord(payload)) {
      throw new PythonRunnerUnavailableError(
        'Python source validation returned an invalid payload.',
      );
    }
    if (payload.runtimeVersion !== PYTHON_RUNTIME_VERSION) {
      throw new PythonRunnerUnavailableError('Python source runtime version is incompatible.');
    }
    if (response.status === 400) {
      throw new PythonStrategyValidationError(validationMessage(payload));
    }
    if (response.status < 200 || response.status >= 300) {
      throw new PythonRunnerUnavailableError(
        'Python source validation service returned an error.',
      );
    }
    if (
      typeof payload.proscriptSource !== 'string' ||
      payload.proscriptSource.trim().length === 0 ||
      Buffer.byteLength(payload.proscriptSource, 'utf8') > MAX_RESPONSE_BYTES
    ) {
      throw new PythonRunnerUnavailableError('Python source validation returned invalid source.');
    }
    return payload.proscriptSource;
  }

  private async requestWithFetch(
    url: URL,
    method: 'GET' | 'POST',
    source?: string,
  ): Promise<RunnerResponse> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        ...(source === undefined
          ? {}
          : {
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ source }),
            }),
        signal: controller.signal,
        redirect: 'error',
      });
    } catch (error) {
      clearTimeout(timeout);
      throw new PythonRunnerUnavailableError(
        controller.signal.aborted
          ? 'Python source validation timed out.'
          : 'Python source validation service is unavailable.',
        { cause: error },
      );
    }

    if (response.redirected || (response.status >= 300 && response.status < 400)) {
      clearTimeout(timeout);
      await response.body?.cancel().catch(() => {});
      throw new PythonRunnerUnavailableError('Python source validation must not redirect.');
    }
    if (!contentTypeIsJson(response.headers.get('content-type'))) {
      clearTimeout(timeout);
      await response.body?.cancel().catch(() => {});
      throw new PythonRunnerUnavailableError(
        'Python source validation returned an invalid content type.',
      );
    }

    try {
      return { status: response.status, text: await readBoundedFetchText(response) };
    } catch (error) {
      if (error instanceof PythonRunnerUnavailableError) throw error;
      throw new PythonRunnerUnavailableError(
        controller.signal.aborted
          ? 'Python source validation timed out.'
          : 'Python source validation response was interrupted.',
        { cause: error },
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  private requestOverUnixSocket(
    path: CompilePath | '/health',
    method: 'GET' | 'POST',
    source?: string,
  ): Promise<RunnerResponse> {
    const body = source === undefined ? null : Buffer.from(JSON.stringify({ source }), 'utf8');
    return new Promise<RunnerResponse>((resolve, reject) => {
      let settled = false;
      let timedOut = false;
      // Assigned once at the setTimeout below, but `finish` closes over it before that
      // point, so the declaration cannot move down to become a const.
      // eslint-disable-next-line prefer-const
      let timeout: NodeJS.Timeout | undefined;

      const finish = (error: Error | null, response?: RunnerResponse): void => {
        if (settled) return;
        settled = true;
        if (timeout) clearTimeout(timeout);
        if (error) reject(error);
        else resolve(response!);
      };

      const request = this.httpRequestImpl(
        {
          socketPath: this.socketPath!,
          path,
          method,
          agent: false,
          headers: body
            ? {
                'content-type': 'application/json',
                'content-length': String(body.byteLength),
                connection: 'close',
              }
            : { connection: 'close' },
        },
        (response) => {
          const status = response.statusCode ?? 0;
          if (status >= 300 && status < 400) {
            finish(
              new PythonRunnerUnavailableError('Python source validation must not redirect.'),
            );
            response.destroy();
            return;
          }

          const contentTypes = responseHeaderValues(response, 'content-type');
          if (contentTypes.length !== 1 || !contentTypeIsJson(contentTypes[0] ?? null)) {
            finish(
              new PythonRunnerUnavailableError(
                'Python source validation returned an invalid content type.',
              ),
            );
            response.destroy();
            return;
          }
          const contentLengths = responseHeaderValues(response, 'content-length');
          if (
            contentLengths.length > 1 ||
            (contentLengths.length === 1 &&
              (!/^\d+$/.test(contentLengths[0]) ||
                BigInt(contentLengths[0]) > MAX_RESPONSE_BYTES))
          ) {
            finish(
              new PythonRunnerUnavailableError(
                contentLengths.length === 1 && /^\d+$/.test(contentLengths[0])
                  ? 'Python source validation response was too large.'
                  : 'Python source validation returned invalid response headers.',
              ),
            );
            response.destroy();
            return;
          }

          const chunks: Buffer[] = [];
          let bytes = 0;
          response.on('data', (chunk: Buffer | string) => {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            bytes += buffer.byteLength;
            if (bytes > MAX_RESPONSE_BYTES) {
              finish(
                new PythonRunnerUnavailableError(
                  'Python source validation response was too large.',
                ),
              );
              response.destroy();
              return;
            }
            chunks.push(buffer);
          });
          response.once('aborted', () => {
            finish(
              new PythonRunnerUnavailableError(
                'Python source validation response was interrupted.',
              ),
            );
          });
          response.once('error', (error) => {
            finish(
              new PythonRunnerUnavailableError(
                'Python source validation response was interrupted.',
                { cause: error },
              ),
            );
          });
          response.once('end', () => {
            if (!response.complete) {
              finish(
                new PythonRunnerUnavailableError(
                  'Python source validation response was interrupted.',
                ),
              );
              return;
            }
            finish(null, { status, text: Buffer.concat(chunks, bytes).toString('utf8') });
          });
        },
      );

      timeout = setTimeout(() => {
        timedOut = true;
        request.destroy(new Error('Python runner request deadline exceeded'));
      }, this.timeoutMs);
      request.once('error', (error) => {
        finish(
          new PythonRunnerUnavailableError(
            timedOut
              ? 'Python source validation timed out.'
              : 'Python source validation service is unavailable.',
            { cause: error },
          ),
        );
      });
      if (body) request.end(body);
      else request.end();
    });
  }
}
