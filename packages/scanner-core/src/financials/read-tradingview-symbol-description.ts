/**
 * Reads TradingView's symbol description (`GET /api/v1/symbol-ast-description/?symbol=EX:SYM`),
 * the text its chart's About shows, and puts it into the quote document's profile.
 *
 * The answer is a text tree, `{ type: 'root', children: [...] }`. Node shapes seen on 2026-10-12
 * over 22 symbols:
 * - a string: every company's whole text is one string child;
 * - `{ type: 'b', children }`: bold text (TVC:DXY);
 * - `{ type: 'url', params: { url, linkText, relFollow } }`: a link with no children (TVC:DXY).
 *
 * Line breaks arrive as `\r\n` inside strings, and the symbol page renders each as `<br>`. The text
 * kept is what the page shows: strings as sent, a link's `linkText`, a node's children in order,
 * line breaks as `\n`, trimmed. KO flattens to 793 characters and JPM to 1540, the lengths of their
 * in-chart About.
 */
import type { TradingViewFundProfile, TradingViewQuoteProfile } from './document.ts';

/** Deeper nesting than any answer seen (2 levels). */
const MAX_DEPTH = 16;
const MAX_NODES = 10_000;
/** About 12 times the longest text seen (NYSE:BRK.B, 1633 characters). */
const MAX_TEXT_LENGTH = 20_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Own keys only: the answer is TradingView's JSON, never trusted for its prototype. */
const readOwn = (record: Record<string, unknown>, key: string): unknown =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/**
 * The answer's text: trimmed, line breaks as `\n`. The client reads it this way, so a body it
 * cannot read is a failed call, not a symbol without a description.
 * @returns `{ text: null }` for a root node with no text; `'unreadable'` for an answer that is not a
 *   root node or passes the depth, node or length bounds. Never throws.
 */
export const readTradingViewSymbolDescriptionAnswer = (
  body: unknown,
): { text: string | null } | 'unreadable' => {
  try {
    if (!isRecord(body) || readOwn(body, 'type') !== 'root') return 'unreadable';
    const parts: string[] = [];
    let nodes = 0;
    let length = 0;
    const append = (text: string): boolean => {
      parts.push(text);
      length += text.length;
      return length <= MAX_TEXT_LENGTH;
    };
    /** `false` once a bound is passed. */
    const visit = (node: unknown, depth: number): boolean => {
      nodes += 1;
      if (nodes > MAX_NODES || depth > MAX_DEPTH) return false;
      if (typeof node === 'string') return append(node);
      if (!isRecord(node)) return true;
      const children = readOwn(node, 'children');
      if (Array.isArray(children)) return children.every((child) => visit(child, depth + 1));
      const params = readOwn(node, 'params');
      const linkText = isRecord(params) ? readOwn(params, 'linkText') : undefined;
      return typeof linkText === 'string' ? append(linkText) : true;
    };
    if (!Array.isArray(readOwn(body, 'children')) || !visit(body, 0)) return 'unreadable';
    const text = parts.join('').replace(/\r\n?/g, '\n').trim();
    return { text: text === '' ? null : text };
  } catch {
    return 'unreadable';
  }
};

/**
 * The answer's text, as `readTradingViewSymbolDescriptionAnswer` reads it.
 * @returns `null` for an answer with no text or one that cannot be read. Never throws.
 */
export const readTradingViewSymbolDescription = (body: unknown): string | null => {
  const answer = readTradingViewSymbolDescriptionAnswer(body);
  return answer === 'unreadable' ? null : answer.text;
};

/**
 * The profile with its About chosen: the symbol description when there is one (the status is then
 * `ok`), else the `business_description` the normalizer kept. Built as a literal in the interface's
 * key order, so the change-only hash depends only on the values.
 * @param description `readTradingViewSymbolDescription`'s text, or the stored one the quote step
 *   keeps when its call got no answer; `null` when there is neither.
 * @returns The profile as it is when neither text exists.
 */
export const withSymbolDescription = (
  profile: TradingViewQuoteProfile,
  description: string | null,
): TradingViewQuoteProfile => {
  if (description === null && profile.about === null) return profile;
  return {
    status: description === null ? profile.status : 'ok',
    ceo: profile.ceo,
    founded: profile.founded,
    website: profile.website,
    about: description ?? profile.about,
    aboutSource: description === null ? 'quote' : 'symbol-description',
  };
};

/** `withSymbolDescription` for a fund's About, which has no CEO, year or website. */
export const withFundSymbolDescription = (
  profile: TradingViewFundProfile,
  description: string | null,
): TradingViewFundProfile => {
  if (description === null && profile.about === null) return profile;
  return {
    status: description === null ? profile.status : 'ok',
    about: description ?? profile.about,
    aboutSource: description === null ? 'quote' : 'symbol-description',
  };
};
