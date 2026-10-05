const MAX_MCP_BODY_BYTES = 16_384;
const MCP_BODY_TIMEOUT_MS = 5_000;

type HealthMcpBody = { body: unknown } | { error: string; status: 400 | 408 | 413 | 415 };

/** Bound the JSON-RPC envelope before the SDK parses an authenticated request. */
export async function readHealthMcpBody(request: Request): Promise<HealthMcpBody> {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
    return { error: 'MCP requests must use application/json.', status: 415 };
  }
  const declaredLength = request.headers.get('content-length');
  if (declaredLength !== null) {
    if (!/^\d+$/.test(declaredLength)) {
      return { error: 'Invalid content length.', status: 400 };
    }
    if (BigInt(declaredLength) > MAX_MCP_BODY_BYTES) {
      return { error: 'MCP request is too large.', status: 413 };
    }
  }
  const reader = request.body?.getReader();
  if (!reader) return { error: 'MCP request body is required.', status: 400 };

  let timeout: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const deadline = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      expired = true;
      reject(new Error('Request body timeout'));
    }, MCP_BODY_TIMEOUT_MS);
  });
  try {
    let byteLength = 0;
    let body = '';
    const decoder = new TextDecoder();
    for (;;) {
      const chunk = await Promise.race([reader.read(), deadline]);
      if (chunk.done) break;
      byteLength += chunk.value.byteLength;
      if (byteLength > MAX_MCP_BODY_BYTES) {
        return { error: 'MCP request is too large.', status: 413 };
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    return { body: JSON.parse(body + decoder.decode()) as unknown };
  } catch {
    return expired
      ? { error: 'MCP request body timed out.', status: 408 }
      : { error: 'Invalid MCP JSON body.', status: 400 };
  } finally {
    clearTimeout(timeout);
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
