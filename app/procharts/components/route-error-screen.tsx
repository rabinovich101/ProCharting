import Link from 'next/link';

/**
 * The shared body of every route-level error and not-found screen.
 * design/DESIGN.md § States, `route-error`, drawn in
 * `design/gallery/components/loading-states.html`.
 *
 * Wrapped in `.chart-terminal` deliberately. The surface ladder and the semantic colours
 * (`--negative`, `--text-muted`, `--border-strong`) are declared on that class, not on
 * `:root` -- a custom property substitutes in the scope where it is declared -- so a screen
 * rendered outside it would resolve none of them and paint unstyled. The wrapper carries no
 * `data-theme`, which is the dark default: an error boundary renders *because* something
 * already failed, so it must not depend on reconstructing account layout state to look right.
 */
export function RouteErrorScreen({
  body,
  label,
  onRetry,
  retryLabel = 'Try again',
  title,
  tone = 'error',
}: {
  body: string;
  label?: string;
  onRetry?: () => void;
  retryLabel?: string;
  title: string;
  /** `empty` is the dashed card. A 404 is not an error -- see DESIGN.md § States. */
  tone?: 'empty' | 'error';
}) {
  return (
    <div className="chart-terminal">
      <div className="route-error" role="alert">
        <div className="route-error-card" data-tone={tone}>
          {label ? <span className="route-error-label">{label}</span> : null}
          <strong>{title}</strong>
          <p>{body}</p>
          <div className="route-error-actions">
            {onRetry ? (
              <button
                className="route-error-button"
                data-variant="primary"
                onClick={onRetry}
                type="button"
              >
                {retryLabel}
              </button>
            ) : null}
            <Link className="route-error-button" data-variant="ghost" href="/">
              Go to chart
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
