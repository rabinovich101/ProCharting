'use client';

import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import {
  ArrowLeft,
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  RotateCw,
  Save,
  Search,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  DEFAULT_SCANNER_FILTERS,
  SCANNER_ASSET_GROUPS,
  isScannerFilterState,
  type ScannerAssetGroup,
  type ScannerFilterState,
  type ScannerPreset,
  type ScannerResponse,
  type ScannerRow,
  type ScannerSortKey,
} from '@/lib/scanner';
import styles from './scanner.module.css';

const PAGE_SIZE = 50;
const MAX_PRESETS = 20;
const PRESET_STORAGE_KEY = 'procharting.scannerPresets';
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_PUBLISHABLE_KEY =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

const ASSET_LABELS: Record<ScannerAssetGroup, string> = {
  stocks: 'Stocks',
  indices: 'Indices',
  spot: 'Spot crypto',
  futures: 'Perpetual futures',
};

interface ScannerPresetRow {
  id: string;
  name: string;
  definition: unknown;
  created_at: string;
  updated_at: string;
}

const createSupabaseClient = (): SupabaseClient | null => {
  if (typeof window === 'undefined' || !SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) return null;
  return createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
};

const loadLocalPresets = (): ScannerPreset[] => {
  if (typeof window === 'undefined') return [];
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(PRESET_STORAGE_KEY) ?? '[]');
    if (!Array.isArray(value)) return [];
    return value.filter((preset): preset is ScannerPreset => {
      if (!preset || typeof preset !== 'object') return false;
      const candidate = preset as Partial<ScannerPreset>;
      return (
        typeof candidate.id === 'string' &&
        typeof candidate.name === 'string' &&
        typeof candidate.createdAt === 'number' &&
        typeof candidate.updatedAt === 'number' &&
        isScannerFilterState(candidate.filters)
      );
    }).slice(0, MAX_PRESETS);
  } catch {
    return [];
  }
};

const persistLocalPresets = (presets: ScannerPreset[]) => {
  window.localStorage.setItem(PRESET_STORAGE_KEY, JSON.stringify(presets.slice(0, MAX_PRESETS)));
};

const mergePresets = (left: ScannerPreset[], right: ScannerPreset[]) => {
  const byId = new Map<string, ScannerPreset>();
  for (const preset of [...left, ...right]) {
    const current = byId.get(preset.id);
    if (!current || preset.updatedAt > current.updatedAt) byId.set(preset.id, preset);
  }
  return Array.from(byId.values())
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_PRESETS);
};

const formatPrice = (value: number, currency: string) => {
  const absolute = Math.abs(value);
  const maximumFractionDigits = absolute >= 100 ? 2 : absolute >= 1 ? 4 : 8;
  return `${value.toLocaleString('en-US', { maximumFractionDigits })}${currency ? ` ${currency}` : ''}`;
};

const formatChange = (value: number, currency: string) =>
  `${value.toLocaleString('en-US', { maximumFractionDigits: 4 })}${currency ? ` ${currency}` : ''}`;

const formatCompact = (value: number) =>
  Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(value);

const formatPercent = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;

const scannerParams = (filters: ScannerFilterState, page: number) => {
  const params = new URLSearchParams({
    assets: filters.assetGroups.join(','),
    query: filters.query,
    minPrice: filters.minPrice,
    maxPrice: filters.maxPrice,
    minChange: filters.minChange,
    maxChange: filters.maxChange,
    minVolume: filters.minVolume,
    maxVolume: filters.maxVolume,
    sort: filters.sort,
    direction: filters.direction,
    offset: String(page * PAGE_SIZE),
    limit: String(PAGE_SIZE),
  });
  return params;
};

export default function ScannerPage() {
  const supabaseRef = useRef<SupabaseClient | null>(null);
  const [filters, setFilters] = useState<ScannerFilterState>({ ...DEFAULT_SCANNER_FILTERS });
  const [rows, setRows] = useState<ScannerRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [updatedAt, setUpdatedAt] = useState(0);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [presets, setPresets] = useState<ScannerPreset[]>([]);
  const [activePresetId, setActivePresetId] = useState('');
  const [presetName, setPresetName] = useState('');
  const [presetStatus, setPresetStatus] = useState('');
  const [authUser, setAuthUser] = useState<User | null>(null);

  const updateFilters = useCallback((patch: Partial<ScannerFilterState>) => {
    setFilters((current) => ({ ...current, ...patch }));
    setPage(0);
    setActivePresetId('');
  }, []);

  useEffect(() => {
    setPresets(loadLocalPresets());
  }, []);

  useEffect(() => {
    const supabase = createSupabaseClient();
    supabaseRef.current = supabase;
    if (!supabase) return;

    let active = true;
    void supabase.auth.getSession().then(({ data }) => {
      if (active) setAuthUser(data.session?.user ?? null);
    });
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      setAuthUser(session?.user ?? null);
    });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    const supabase = supabaseRef.current;
    if (!supabase || !authUser) return;
    let cancelled = false;

    const syncPresets = async () => {
      const { data, error: syncError } = await supabase
        .from('scanner_presets')
        .select('id, name, definition, created_at, updated_at')
        .order('updated_at', { ascending: false })
        .limit(MAX_PRESETS);
      if (cancelled) return;
      if (syncError) {
        setPresetStatus('Presets are saved locally; account sync is unavailable.');
        return;
      }

      const remote = ((data ?? []) as ScannerPresetRow[]).flatMap((row): ScannerPreset[] => {
        if (!isScannerFilterState(row.definition)) return [];
        return [{
          id: row.id,
          name: row.name,
          filters: row.definition,
          createdAt: Date.parse(row.created_at),
          updatedAt: Date.parse(row.updated_at),
        }];
      });
      const merged = mergePresets(loadLocalPresets(), remote);
      setPresets(merged);
      persistLocalPresets(merged);

      const rowsToSync = merged.map((preset) => ({
        id: preset.id,
        user_id: authUser.id,
        name: preset.name,
        definition: preset.filters,
        created_at: new Date(preset.createdAt).toISOString(),
        updated_at: new Date(preset.updatedAt).toISOString(),
      }));
      if (rowsToSync.length > 0) {
        const { error: upsertError } = await supabase.from('scanner_presets').upsert(rowsToSync);
        if (!cancelled) {
          setPresetStatus(upsertError ? 'Presets are saved locally; account sync is unavailable.' : 'Presets synced to your account.');
        }
      }
    };

    void syncPresets();
    return () => {
      cancelled = true;
    };
  }, [authUser]);

  useEffect(() => {
    const controller = new AbortController();
    const handle = window.setTimeout(async () => {
      setLoading(true);
      setError('');
      try {
        const response = await fetch(`/api/scanner?${scannerParams(filters, page)}`, {
          signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data?.error || 'Scanner data could not be loaded.');
        const scannerData = data as ScannerResponse;
        setRows(scannerData.rows);
        setTotal(scannerData.total);
        setWarnings(scannerData.warnings);
        setUpdatedAt(scannerData.updatedAt);
      } catch (fetchError) {
        if (controller.signal.aborted) return;
        setRows([]);
        setTotal(0);
        setWarnings([]);
        setError(fetchError instanceof Error ? fetchError.message : 'Scanner data could not be loaded.');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 250);

    return () => {
      controller.abort();
      window.clearTimeout(handle);
    };
  }, [filters, page, refreshNonce]);

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const resultStart = total === 0 ? 0 : page * PAGE_SIZE + 1;
  const resultEnd = Math.min(total, (page + 1) * PAGE_SIZE);

  const toggleAssetGroup = (group: ScannerAssetGroup) => {
    setFilters((current) => {
      const selected = current.assetGroups.includes(group);
      if (selected && current.assetGroups.length === 1) return current;
      return {
        ...current,
        assetGroups: selected
          ? current.assetGroups.filter((value) => value !== group)
          : SCANNER_ASSET_GROUPS.filter((value) => [...current.assetGroups, group].includes(value)),
      };
    });
    setPage(0);
    setActivePresetId('');
  };

  const changeSort = (sort: ScannerSortKey) => {
    updateFilters({
      sort,
      direction: filters.sort === sort && filters.direction === 'desc' ? 'asc' : 'desc',
    });
  };

  const savePreset = async () => {
    const name = presetName.trim();
    if (!name) {
      setPresetStatus('Name the preset before saving.');
      return;
    }

    const now = Date.now();
    const existing = activePresetId ? presets.find((preset) => preset.id === activePresetId) : undefined;
    const preset: ScannerPreset = {
      id: existing?.id ?? crypto.randomUUID(),
      name,
      filters: { ...filters, assetGroups: [...filters.assetGroups] },
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const next = mergePresets(presets.filter((value) => value.id !== preset.id), [preset]);
    setPresets(next);
    persistLocalPresets(next);
    setActivePresetId(preset.id);
    setPresetName(preset.name);
    setPresetStatus(authUser ? 'Preset saved and syncing…' : 'Preset saved locally. Sign in from the chart to sync it.');

    const supabase = supabaseRef.current;
    if (supabase && authUser) {
      const { error: syncError } = await supabase.from('scanner_presets').upsert({
        id: preset.id,
        user_id: authUser.id,
        name: preset.name,
        definition: preset.filters,
        created_at: new Date(preset.createdAt).toISOString(),
        updated_at: new Date(preset.updatedAt).toISOString(),
      });
      setPresetStatus(syncError ? 'Preset saved locally; account sync failed.' : 'Preset saved to your account.');
    }
  };

  const applyPreset = (presetId: string) => {
    setActivePresetId(presetId);
    const preset = presets.find((value) => value.id === presetId);
    if (!preset) {
      setPresetName('');
      return;
    }
    setPresetName(preset.name);
    setFilters({ ...preset.filters, assetGroups: [...preset.filters.assetGroups] });
    setPage(0);
    setPresetStatus(`Loaded ${preset.name}.`);
  };

  const deletePreset = async () => {
    if (!activePresetId) return;
    const next = presets.filter((preset) => preset.id !== activePresetId);
    setPresets(next);
    persistLocalPresets(next);
    const deletingId = activePresetId;
    setActivePresetId('');
    setPresetName('');
    setPresetStatus('Preset deleted.');
    const supabase = supabaseRef.current;
    if (supabase && authUser) {
      await supabase.from('scanner_presets').delete().eq('id', deletingId);
    }
  };

  const resetFilters = () => {
    setFilters({ ...DEFAULT_SCANNER_FILTERS, assetGroups: ['stocks'] });
    setPage(0);
    setActivePresetId('');
    setPresetName('');
  };

  const openChart = (row: ScannerRow) => {
    window.location.assign(`/?symbol=${encodeURIComponent(row.id)}`);
  };

  const activeAssetLabel = useMemo(
    () => filters.assetGroups.map((group) => ASSET_LABELS[group]).join(' + '),
    [filters.assetGroups],
  );

  return (
    <main className={styles.shell}>
      <header className={styles.topbar}>
        <a className={styles.backLink} href="/" aria-label="Back to chart">
          <ArrowLeft size={17} />
          <span>Chart</span>
        </a>
        <div className={styles.brandLockup}>
          <span className={styles.brandMark} aria-hidden="true">P</span>
          <div>
            <strong>ProCharting</strong>
            <span>Market scanner</span>
          </div>
        </div>
        <div className={styles.syncState} data-synced={authUser ? 'true' : 'false'}>
          <span />
          {authUser ? 'Account presets on' : 'Local presets'}
        </div>
      </header>

      <section className={styles.workspace} aria-labelledby="scanner-title">
        <div className={styles.headingRow}>
          <div>
            <span className={styles.eyebrow}>Unified market view</span>
            <h1 id="scanner-title">Asset scanner</h1>
            <p>{activeAssetLabel} · price, change and volume in one sortable tape</p>
          </div>
          <button className={styles.refreshButton} type="button" onClick={() => setRefreshNonce((value) => value + 1)}>
            <RotateCw size={15} />
            Refresh
          </button>
        </div>

        <div className={styles.controlDeck}>
          <div className={styles.assetStrip} aria-label="Asset types">
            {SCANNER_ASSET_GROUPS.map((group) => {
              const checked = filters.assetGroups.includes(group);
              return (
                <button
                  className={styles.assetChip}
                  data-checked={checked ? 'true' : 'false'}
                  type="button"
                  key={group}
                  aria-pressed={checked}
                  onClick={() => toggleAssetGroup(group)}
                >
                  <span className={styles.checkBox}>{checked && <Check size={11} strokeWidth={3} />}</span>
                  {ASSET_LABELS[group]}
                </button>
              );
            })}
          </div>

          <div className={styles.filterRow}>
            <label className={styles.searchField}>
              <Search size={16} aria-hidden="true" />
              <input
                type="search"
                value={filters.query}
                placeholder="Search symbol, company or market"
                onChange={(event) => updateFilters({ query: event.target.value })}
              />
            </label>
            <NumericFilter label="Min price" value={filters.minPrice} onChange={(minPrice) => updateFilters({ minPrice })} />
            <NumericFilter label="Max price" value={filters.maxPrice} onChange={(maxPrice) => updateFilters({ maxPrice })} />
            <NumericFilter label="Min change %" value={filters.minChange} onChange={(minChange) => updateFilters({ minChange })} />
            <NumericFilter label="Max change %" value={filters.maxChange} onChange={(maxChange) => updateFilters({ maxChange })} />
            <NumericFilter label="Min traded value" value={filters.minVolume} onChange={(minVolume) => updateFilters({ minVolume })} />
            <NumericFilter label="Max traded value" value={filters.maxVolume} onChange={(maxVolume) => updateFilters({ maxVolume })} />
            <button className={styles.resetButton} type="button" onClick={resetFilters}>Reset</button>
          </div>

          <div className={styles.presetRow}>
            <Bookmark size={16} aria-hidden="true" />
            <select aria-label="Saved scanner presets" value={activePresetId} onChange={(event) => applyPreset(event.target.value)}>
              <option value="">Saved presets</option>
              {presets.map((preset) => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
            </select>
            <input
              aria-label="Preset name"
              type="text"
              maxLength={80}
              placeholder="Preset name"
              value={presetName}
              onChange={(event) => setPresetName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void savePreset();
              }}
            />
            <button className={styles.saveButton} type="button" onClick={() => void savePreset()}>
              <Save size={14} />
              Save
            </button>
            <button className={styles.iconButton} type="button" aria-label="Delete selected preset" disabled={!activePresetId} onClick={() => void deletePreset()}>
              <Trash2 size={15} />
            </button>
            <span className={styles.presetStatus} role="status">{presetStatus}</span>
          </div>
        </div>

        {warnings.length > 0 && <div className={styles.warning} role="status">{warnings.join(' ')}</div>}

        <section className={styles.tablePanel} aria-label="Scanner results">
          <div className={styles.tableMeta}>
            <div>
              <strong>{total.toLocaleString()}</strong>
              <span>matching assets</span>
            </div>
            <span>{updatedAt ? `Updated ${new Date(updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}` : 'Loading market data'}</span>
          </div>

          <div className={styles.tableViewport} aria-busy={loading}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <SortHeader label="Symbol" sort="symbol" filters={filters} onSort={changeSort} />
                  <th>Type</th>
                  <th>Market</th>
                  <SortHeader label="Price" sort="price" filters={filters} onSort={changeSort} numeric />
                  <SortHeader label="Change %" sort="changePercent" filters={filters} onSort={changeSort} numeric />
                  <th className={styles.numeric}>Change</th>
                  <SortHeader label="Volume" sort="volume" filters={filters} onSort={changeSort} numeric />
                  <SortHeader label="Traded value" sort="quoteVolume" filters={filters} onSort={changeSort} numeric />
                  <th className={styles.numeric}>High</th>
                  <th className={styles.numeric}>Low</th>
                </tr>
              </thead>
              <tbody>
                {!loading && !error && rows.map((row) => {
                  const tone = row.changePercent > 0 ? 'positive' : row.changePercent < 0 ? 'negative' : 'flat';
                  return (
                    <tr
                      key={`${row.venue}:${row.symbol}`}
                      tabIndex={0}
                      role="link"
                      aria-label={`Open ${row.symbol} chart`}
                      onClick={() => openChart(row)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') openChart(row);
                      }}
                    >
                      <td className={styles.symbolCell}>
                        <span className={styles.assetBadge} style={{ '--asset-color': row.color ?? '#5078ff' } as React.CSSProperties}>
                          {row.symbol.replace(/[^A-Z0-9]/gi, '').slice(0, 2)}
                        </span>
                        <span>
                          <strong>{row.symbol}</strong>
                          <small>{row.name}</small>
                        </span>
                      </td>
                      <td><span className={styles.typePill} data-type={row.assetGroup}>{ASSET_LABELS[row.assetGroup]}</span></td>
                      <td className={styles.marketCell}>{row.market}</td>
                      <td className={styles.numeric}>{formatPrice(row.price, row.currency)}</td>
                      <td className={styles.numeric} data-tone={tone}>{formatPercent(row.changePercent)}</td>
                      <td className={styles.numeric} data-tone={tone}>{row.change > 0 ? '+' : ''}{formatChange(row.change, row.currency)}</td>
                      <td className={styles.numeric}>{formatCompact(row.volume)}</td>
                      <td className={styles.numeric}>{formatCompact(row.quoteVolume)} {row.currency}</td>
                      <td className={styles.numeric}>{formatPrice(row.high, row.currency)}</td>
                      <td className={styles.numeric}>{formatPrice(row.low, row.currency)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {loading && <div className={styles.tableState}><span className={styles.spinner} />Scanning selected markets…</div>}
            {!loading && error && <div className={styles.tableState} role="alert"><strong>Scanner unavailable</strong><span>{error}</span><button type="button" onClick={() => setRefreshNonce((value) => value + 1)}>Try again</button></div>}
            {!loading && !error && rows.length === 0 && <div className={styles.tableState}><strong>No assets match</strong><span>Broaden the price, change, or traded-value range.</span><button type="button" onClick={resetFilters}>Reset filters</button></div>}
          </div>

          <footer className={styles.pagination}>
            <span>{resultStart.toLocaleString()}–{resultEnd.toLocaleString()} of {total.toLocaleString()}</span>
            <div>
              <button type="button" aria-label="Previous scanner page" disabled={page === 0 || loading} onClick={() => setPage((value) => Math.max(0, value - 1))}><ChevronLeft size={16} /></button>
              <span>Page {page + 1} of {pageCount}</span>
              <button type="button" aria-label="Next scanner page" disabled={page + 1 >= pageCount || loading} onClick={() => setPage((value) => value + 1)}><ChevronRight size={16} /></button>
            </div>
          </footer>
        </section>
      </section>
    </main>
  );
}

function NumericFilter({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className={styles.numericFilter}>
      <span>{label}</span>
      <input type="number" inputMode="decimal" value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function SortHeader({
  label,
  sort,
  filters,
  onSort,
  numeric = false,
}: {
  label: string;
  sort: ScannerSortKey;
  filters: ScannerFilterState;
  onSort: (sort: ScannerSortKey) => void;
  numeric?: boolean;
}) {
  const active = filters.sort === sort;
  return (
    <th
      className={numeric ? styles.numeric : undefined}
      aria-sort={active ? (filters.direction === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button type="button" onClick={() => onSort(sort)}>
        {label}
        <span aria-hidden="true">{active ? (filters.direction === 'asc' ? '↑' : '↓') : '↕'}</span>
      </button>
    </th>
  );
}
