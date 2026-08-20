import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

interface IndicatorLegendCollapseContextValue {
  collapsed: boolean;
  toggle: () => void;
}

const IndicatorLegendCollapseContext = createContext<IndicatorLegendCollapseContextValue | null>(
  null,
);

export function IndicatorLegendCollapseProvider({ children }: { children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  const toggle = useCallback(() => {
    setCollapsed((current) => !current);
  }, []);
  const value = useMemo(() => ({ collapsed, toggle }), [collapsed, toggle]);

  return (
    <IndicatorLegendCollapseContext.Provider value={value}>
      {children}
    </IndicatorLegendCollapseContext.Provider>
  );
}

export function useIndicatorLegendCollapse() {
  const context = useContext(IndicatorLegendCollapseContext);
  if (!context) {
    throw new Error('Indicator legend collapse state requires a pane overlay provider.');
  }
  return context;
}
