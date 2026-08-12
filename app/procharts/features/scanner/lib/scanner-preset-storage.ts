import 'client-only';

import { isScannerFilterState, isScannerTableView, type ScannerPreset } from '@/lib/scanner';

export const MAX_SCANNER_PRESETS = 20;

const PRESET_STORAGE_KEY = 'procharting.scannerPresets';

export interface ScannerPresetRow {
  id: string;
  name: string;
  definition: unknown;
  created_at: string;
  updated_at: string;
}

export const loadLocalScannerPresets = (): ScannerPreset[] => {
  if (typeof window === 'undefined') return [];
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(PRESET_STORAGE_KEY) ?? '[]');
    if (!Array.isArray(value)) return [];
    return value
      .flatMap((preset): ScannerPreset[] => {
        if (!preset || typeof preset !== 'object') return [];
        const candidate = preset as Partial<ScannerPreset>;
        if (
          typeof candidate.id !== 'string' ||
          typeof candidate.name !== 'string' ||
          typeof candidate.createdAt !== 'number' ||
          typeof candidate.updatedAt !== 'number' ||
          !isScannerFilterState(candidate.filters)
        ) {
          return [];
        }
        return [
          {
            id: candidate.id,
            name: candidate.name,
            filters: candidate.filters,
            tableView: isScannerTableView(candidate.tableView) ? candidate.tableView : 'custom',
            createdAt: candidate.createdAt,
            updatedAt: candidate.updatedAt,
          },
        ];
      })
      .slice(0, MAX_SCANNER_PRESETS);
  } catch {
    return [];
  }
};

export const persistLocalScannerPresets = (presets: ScannerPreset[]) => {
  window.localStorage.setItem(
    PRESET_STORAGE_KEY,
    JSON.stringify(presets.slice(0, MAX_SCANNER_PRESETS)),
  );
};

export const mergeScannerPresets = (left: ScannerPreset[], right: ScannerPreset[]) => {
  const byId = new Map<string, ScannerPreset>();
  for (const preset of [...left, ...right]) {
    const current = byId.get(preset.id);
    if (!current || preset.updatedAt > current.updatedAt) byId.set(preset.id, preset);
  }
  return Array.from(byId.values())
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_SCANNER_PRESETS);
};
