import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

interface IndicatorLegendCollapseContextValue {
  collapsed: boolean;
  /**
   * Reported by the price stack once it has measured itself against its pane. It only
   * decides the default: any explicit click on the chevron wins for the rest of the session.
   */
  setAutoCollapsed: (collapsed: boolean) => void;
  setToggleHost: (node: HTMLSpanElement | null) => void;
  toggle: () => void;
  toggleHost: HTMLSpanElement | null;
}

const IndicatorLegendCollapseContext = createContext<IndicatorLegendCollapseContextValue | null>(
  null,
);

export function IndicatorLegendCollapseProvider({ children }: { children: ReactNode }) {
  // `null` means "follow the fit measurement"; a boolean means the user has chosen.
  const [manualCollapsed, setManualCollapsed] = useState<boolean | null>(null);
  const [autoCollapsed, setAutoCollapsedState] = useState(false);
  const [toggleHost, setToggleHostNode] = useState<HTMLSpanElement | null>(null);
  const collapsed = manualCollapsed ?? autoCollapsed;
  // The toggle flips whatever is on screen, so it has to read the resolved value and not
  // just `manualCollapsed`, which is still `null` on the first click of an auto-collapsed stack.
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;
  const setToggleHost = useCallback((node: HTMLSpanElement | null) => {
    setToggleHostNode(node);
  }, []);
  const setAutoCollapsed = useCallback((next: boolean) => {
    setAutoCollapsedState(next);
  }, []);
  const toggle = useCallback(() => {
    setManualCollapsed(!collapsedRef.current);
  }, []);
  const value = useMemo(
    () => ({ collapsed, setAutoCollapsed, setToggleHost, toggle, toggleHost }),
    [collapsed, setAutoCollapsed, setToggleHost, toggle, toggleHost],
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
