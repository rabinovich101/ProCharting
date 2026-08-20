import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

interface IndicatorLegendCollapseContextValue {
  collapsed: boolean;
  setToggleHost: (node: HTMLSpanElement | null) => void;
  toggle: () => void;
  toggleHost: HTMLSpanElement | null;
}

const IndicatorLegendCollapseContext = createContext<IndicatorLegendCollapseContextValue | null>(
  null,
);

export function IndicatorLegendCollapseProvider({ children }: { children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  const [toggleHost, setToggleHostNode] = useState<HTMLSpanElement | null>(null);
  const setToggleHost = useCallback((node: HTMLSpanElement | null) => {
    setToggleHostNode(node);
  }, []);
  const toggle = useCallback(() => {
    setCollapsed((current) => !current);
  }, []);
  const value = useMemo(
    () => ({ collapsed, setToggleHost, toggle, toggleHost }),
    [collapsed, setToggleHost, toggle, toggleHost],
  );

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
