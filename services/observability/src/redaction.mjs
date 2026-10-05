const PRIVATE_KEY =
  /password|passwd|secret|token|authorization|cookie|api[-_]?key|access[-_]?key|private[-_]?key|credential|session|cmdline|command[-_]?line|argv|environ|^_?(?:cmd|command|args|arguments|env)$|email|remote[-_]?ip|client[-_]?ip|user[-_]?id|username|source|query|statement|sql|body|headers/i;

/** Logs are operational data, never a channel for credentials, request payloads or identities. */
export function redactText(value) {
  const text = String(value);
  if (text.length > 16384) return '[TRUNCATED]';
  return (
    text
      .replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '')
      .replace(/\b(?:Bearer|Basic)\s+[^\s,;"'}]+/gi, '[REDACTED]')
      // Shell values can contain escaped whitespace and escaped quotes.
      .replace(
        /((?:--?)?(?:password|passwd|secret|token|authorization|cookie|api[-_]?key|access[-_]?key|private[-_]?key|credential|session)[\w-]*["']?(?:\s*[:=]\s*|\s+))(?:\\"[\s\S]*?(?:\\"|$)|\\'[\s\S]*?(?:\\'|$)|"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|\\.|[^\s,;&}"'\\])+/gi,
        '$1[REDACTED]',
      )
      .replace(/pch_[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}/g, '[REDACTED]')
      .replace(/(\b[a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[REDACTED]@')
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED]')
      .replace(
        /((?:password|passwd|secret|token|authorization|cookie|api[-_]?key|access[-_]?key|private[-_]?key|credential|session)[\w-]*["']?\s*[:=]\s*)('[^']*'|"[^"]*"|[^\s,;&}]+)/gi,
        '$1[REDACTED]',
      )
      .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[REDACTED]')
      .replace(/(https?:\/\/[^\s?#]+)\?[^\s#]*/gi, '$1?[REDACTED]')
      .replace(/(\/[a-z0-9_./%-]+)\?[^\s"']*/gi, '$1?[REDACTED]')
      .slice(0, 4000)
  );
}

export function redactValue(value, depth = 0) {
  if (depth > 5) return '[TRUNCATED]';
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.slice(0, 30).map((entry) => redactValue(entry, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 50)
        .map(([key, entry]) => [
          redactText(key).slice(0, 100),
          PRIVATE_KEY.test(key)
            ? '[REDACTED]'
            : /^(uri|path|url)$/i.test(key) && typeof entry === 'string'
              ? redactText(entry.split('?')[0])
              : redactValue(entry, depth + 1),
        ]),
    );
  }
  return value;
}

export const redactLogValue = redactValue;
