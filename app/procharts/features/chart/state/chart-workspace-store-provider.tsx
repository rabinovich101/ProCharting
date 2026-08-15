'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';
import { useStore } from 'zustand';
import {
  createChartWorkspaceStore,
  type ChartWorkspaceStore,
  type ChartWorkspaceStoreApi,
} from './chart-workspace-store';

const ChartWorkspaceStoreContext = createContext<ChartWorkspaceStoreApi | null>(null);

interface ChartWorkspaceStoreProviderProps {
  children: ReactNode;
}

export function ChartWorkspaceStoreProvider({ children }: ChartWorkspaceStoreProviderProps) {
  const [store] = useState(createChartWorkspaceStore);

  return (
    <ChartWorkspaceStoreContext.Provider value={store}>
      {children}
    </ChartWorkspaceStoreContext.Provider>
  );
}

export function useChartWorkspaceStore<Selection>(
  selector: (state: ChartWorkspaceStore) => Selection,
): Selection {
  const store = useContext(ChartWorkspaceStoreContext);

  if (store === null) {
    throw new Error('useChartWorkspaceStore must be used within ChartWorkspaceStoreProvider.');
  }

  return useStore(store, selector);
}
