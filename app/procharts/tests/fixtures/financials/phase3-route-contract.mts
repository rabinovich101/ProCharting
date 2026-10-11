/**
 * The route's scanner-contract checks as released before Phase 4: `isSections`,
 * `isDocumentOrNull`, `isReadyResponse`, `isPendingResponse` and `isSettledResponse`, with the
 * constants and helpers they read, copied verbatim from
 * `git show d89f965f:app/procharts/lib/financials-service.ts` (lines 132-134, 140-185 and
 * 209-215). An app of that release runs beside a Phase 4 scanner during a blue-green switch and
 * after an app rollback; tests/financials-route.test.mts runs Phase 4 bodies through these copies.
 * Never edit the copied lines.
 */
import { FINANCIALS_SCHEMA_VERSION } from '../../../../../packages/scanner-core/src/financials/document.ts';
import type {
  FinancialsPending,
  FinancialsReady,
  FinancialsResponse,
  FinancialsSections,
} from '../../../types/financials.ts';

const SECTION_STATES: ReadonlySet<string> = new Set(['ready', 'pending', 'unavailable', 'failed']);
const VIEW_KINDS: ReadonlySet<string> = new Set(['company', 'fund']);
const STATEMENT_SOURCES: ReadonlySet<string> = new Set(['sec', 'tradingview']);
const CIK_PATTERN = /^\d{10}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isMember = (allowed: ReadonlySet<string>, value: unknown): boolean =>
  typeof value === 'string' && allowed.has(value);

/** `prices` is absent from a scanner older than Phase 3. */
const isSections = (value: unknown): value is FinancialsSections =>
  isRecord(value) &&
  isMember(SECTION_STATES, value.statements) &&
  isMember(SECTION_STATES, value.tradingview) &&
  (value.prices === undefined || isMember(SECTION_STATES, value.prices));

/** Only the envelope: the scanner built the series, and the UI reads them defensively. */
const isDocumentOrNull = (value: unknown, source: string): boolean =>
  value === null ||
  (isRecord(value) && value.source === source && value.schemaVersion === FINANCIALS_SCHEMA_VERSION);

const isReadyResponse = (value: unknown): value is FinancialsReady =>
  isRecord(value) &&
  value.status === 'ready' &&
  typeof value.symbol === 'string' &&
  typeof value.ticker === 'string' &&
  isMember(VIEW_KINDS, value.viewKind) &&
  (value.cik === null || (typeof value.cik === 'string' && CIK_PATTERN.test(value.cik))) &&
  typeof value.multiClassIssuer === 'boolean' &&
  (value.statementSource === null || isMember(STATEMENT_SOURCES, value.statementSource)) &&
  isSections(value.sections) &&
  typeof value.refreshing === 'boolean' &&
  isDocumentOrNull(value.statements, 'sec-statements') &&
  isDocumentOrNull(value.tradingview, 'tradingview') &&
  // The Statements tab reads the document `statementSource` names, so it must be there.
  (value.statementSource !== 'sec' || value.statements !== null) &&
  (value.statementSource !== 'tradingview' || value.tradingview !== null);

const isPendingResponse = (value: unknown): value is FinancialsPending =>
  isRecord(value) &&
  value.status === 'pending' &&
  typeof value.symbol === 'string' &&
  isSections(value.sections) &&
  typeof value.retryAfterMs === 'number' &&
  Number.isFinite(value.retryAfterMs) &&
  value.retryAfterMs >= 0;

const isSettledResponse = (response: FinancialsResponse): boolean =>
  response.status === 'unavailable' ||
  (response.status === 'ready' &&
    !response.refreshing &&
    response.sections.statements !== 'pending' &&
    response.sections.tradingview !== 'pending' &&
    response.sections.prices !== 'pending');

export { isDocumentOrNull, isPendingResponse, isReadyResponse, isSections, isSettledResponse };
