import { FinancialsIcon } from '@/features/financials/components/financials-icons';

/**
 * The Financials view's data states (design/gallery/components/financials-view.html, "data
 * states"). The action buttons reuse the app's route-error buttons, which mirror the gallery's
 * `.pc-btn-primary` / `.pc-btn-ghost`.
 */

interface PreparingLineProps {
  displaySymbol: string;
  stillPreparing: boolean;
  onRetry: () => void;
}

/** The worker is fetching the symbol: one status line above the skeleton, Retry after 60 s. */
export function PreparingLine({ displaySymbol, stillPreparing, onRetry }: PreparingLineProps) {
  return (
    <div className="fin-preparing" role="status">
      <span className="fin-spinner" aria-hidden="true" />
      {stillPreparing
        ? `Still preparing ${displaySymbol}. Statements arrive first; you can keep this open or come back later.`
        : `Preparing financial data for ${displaySymbol}. The first open of a symbol takes a few seconds.`}
      {stillPreparing ? (
        <span className="route-error-actions fin-preparing-actions">
          <button
            className="route-error-button"
            data-variant="ghost"
            onClick={onRetry}
            type="button"
          >
            Retry
          </button>
        </span>
      ) : null}
    </div>
  );
}

/** A settled answer: the symbol has no financials. A fact, so no frame and no skeleton. */
export function UnavailableFact() {
  return (
    <div className="fin-fact-empty">
      <FinancialsIcon name="financials" />
      <strong>No financials for this symbol</strong>
      <p>
        Financial statements exist for listed companies. Search for a stock or an ETF to see its
        financials or fund profile.
      </p>
    </div>
  );
}

interface FailedCardProps {
  displaySymbol: string;
  onRetry: () => void;
  onBack: () => void;
}

/** The app or the scanner did not answer: route-error grammar inside the view. */
export function FailedCard({ displaySymbol, onRetry, onBack }: FailedCardProps) {
  return (
    <div className="fin-error" role="alert">
      <span className="fin-error-label">Financials unavailable</span>
      <div className="fin-error-card">
        <p>{`Couldn't load financial data for ${displaySymbol}. The data service didn't answer.`}</p>
        <div className="route-error-actions">
          <button
            className="route-error-button"
            data-variant="primary"
            onClick={onRetry}
            type="button"
          >
            Retry
          </button>
          <button
            className="route-error-button"
            data-variant="ghost"
            onClick={onBack}
            type="button"
          >
            Back to chart
          </button>
        </div>
      </div>
    </div>
  );
}

interface SignedOutCardProps {
  onSignIn: () => void;
  onBack: () => void;
}

/**
 * The session is gone. The failed card's layout in the dashed tone: signing in is an action the
 * reader takes, not a failure.
 */
export function SignedOutCard({ onSignIn, onBack }: SignedOutCardProps) {
  return (
    <div className="fin-error" data-tone="signed-out" role="status">
      <div className="fin-error-card">
        <p>Sign in to see financial data.</p>
        <div className="route-error-actions">
          <button
            className="route-error-button"
            data-variant="primary"
            onClick={onSignIn}
            type="button"
          >
            Sign in
          </button>
          <button
            className="route-error-button"
            data-variant="ghost"
            onClick={onBack}
            type="button"
          >
            Back to chart
          </button>
        </div>
      </div>
    </div>
  );
}

/** A tab whose phase has not shipped yet. */
export function TabUnavailable({ label }: { label: string }) {
  return (
    <div className="fin-section">
      <p className="fin-unavailable">{`${label} is not available yet.`}</p>
    </div>
  );
}

/** A ready answer with no statement source and nothing pending. */
export function StatementsUnavailable() {
  return (
    <div className="fin-section">
      <p className="fin-unavailable">{"Financial statements aren't reported for this symbol."}</p>
    </div>
  );
}
