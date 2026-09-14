import type { ReactNode } from 'react';

export type HeaderIconName =
  | 'menu'
  | 'indicators'
  | 'templates'
  | 'alert'
  | 'replay'
  | 'undo'
  | 'redo'
  | 'layout'
  | 'caret'
  | 'search'
  | 'settings'
  | 'fullscreen'
  | 'snapshot';

export const HEADER_ICON_PATHS: Record<HeaderIconName, ReactNode> = {
  menu: (
    <>
      <path d="M3 5.5h14" />
      <path d="M3 10h14" />
      <path d="M3 14.5h14" />
    </>
  ),
  indicators: (
    <>
      <path d="M3 13.4c1.8 0 2.2-7 4.4-7 2.5 0 2.3 7 4.9 7 2 0 2.5-5 4.7-5" />
      <circle cx="7.4" cy="6.4" r="1" fill="currentColor" stroke="none" />
      <circle cx="12.3" cy="13.4" r="1" fill="currentColor" stroke="none" />
      <path d="M3.2 16.5h13.6" />
    </>
  ),
  templates: (
    <>
      <rect x="3.2" y="3.2" width="5.2" height="5.2" rx="1.25" />
      <rect x="11.6" y="3.2" width="5.2" height="5.2" rx="1.25" />
      <rect x="3.2" y="11.6" width="5.2" height="5.2" rx="1.25" />
      <rect x="11.6" y="11.6" width="5.2" height="5.2" rx="1.25" />
    </>
  ),
  alert: (
    <>
      <circle cx="10" cy="10.5" r="5.9" />
      <path d="M10 7.2v3.5l2.6 1.7" />
      <path d="M5.5 3.7 3.6 5.5" />
      <path d="M14.5 3.7l1.9 1.8" />
      <path d="M7.8 16.8h4.4" />
    </>
  ),
  replay: (
    <>
      <path d="M8.6 5.8 4.2 10l4.4 4.2" />
      <path d="M15 5.8 10.6 10l4.4 4.2" />
      <path d="M17 5.4v9.2" />
    </>
  ),
  undo: (
    <>
      <path d="m9 7-5 5 5 5" />
      <path d="M4 12h9.5a6.5 6.5 0 0 1 6.5 6.5" />
    </>
  ),
  redo: (
    <>
      <path d="m15 7 5 5-5 5" />
      <path d="M20 12h-9.5A6.5 6.5 0 0 0 4 18.5" />
    </>
  ),
  layout: (
    <>
      <rect x="3.4" y="3.4" width="13.2" height="13.2" rx="2" />
      <path d="M8.3 3.6v12.8" />
      <path d="M3.6 8.8h12.8" />
    </>
  ),
  caret: <path d="M6.5 8.2 10 11.8l3.5-3.6" />,
  search: (
    <>
      <circle cx="8.8" cy="8.8" r="4.9" />
      <path d="m12.5 12.5 4 4" />
    </>
  ),
  settings: (
    <>
      <circle cx="10" cy="10" r="2.7" />
      <path d="M10 2.8v2" />
      <path d="M10 15.2v2" />
      <path d="M2.8 10h2" />
      <path d="M15.2 10h2" />
      <path d="m4.9 4.9 1.4 1.4" />
      <path d="m13.7 13.7 1.4 1.4" />
      <path d="m15.1 4.9-1.4 1.4" />
      <path d="m6.3 13.7-1.4 1.4" />
    </>
  ),
  fullscreen: (
    <>
      <path d="M7.4 3.4h-4v4" />
      <path d="M12.6 3.4h4v4" />
      <path d="M16.6 12.6v4h-4" />
      <path d="M3.4 12.6v4h4" />
    </>
  ),
  snapshot: (
    <>
      <path d="M6.5 6.3 7.8 4.4h4.4l1.3 1.9H16a2 2 0 0 1 2 2v6.1a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8.3a2 2 0 0 1 2-2h2.5z" />
      <circle cx="10" cy="11.2" r="3.1" />
    </>
  ),
};

export function HeaderIcon({ name }: { name: HeaderIconName }) {
  const viewBox = name === 'undo' || name === 'redo' ? '0 0 24 24' : '0 0 20 20';

  return (
    <svg className="header-icon" viewBox={viewBox} aria-hidden="true" focusable="false">
      {HEADER_ICON_PATHS[name]}
    </svg>
  );
}
