// Typecheck-only stand-in for 'react'. get_financials bundles the pure
// features/financials/lib view models, whose shared types reach two type-only
// `ReactNode` imports in component props; the bundle itself has no React, and
// this package's install has no React types.
export type ReactNode = unknown;
