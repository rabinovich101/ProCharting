'use client';

import { useEffect, type ReactNode } from 'react';

export function DocsThemeBoundary({ children }: { children: ReactNode }) {
  useEffect(
    () => () => {
      document.documentElement.classList.remove('dark', 'light');
      document.documentElement.style.removeProperty('color-scheme');
    },
    [],
  );

  return children;
}
