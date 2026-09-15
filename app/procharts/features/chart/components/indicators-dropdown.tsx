import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { ChartNoAxesCombined, Pencil, Plus } from 'lucide-react';

import { Skeleton } from '@/components/ui/skeleton';

import { INDICATOR_DEFINITIONS, type ActiveIndicator } from '@/lib/indicators';
import type { IndicatorLanguage, SharedProScriptIndicator } from '@/lib/sharedIndicators';
import { HeaderIcon } from './header-icon';
import { LockGlyph, focusMenuItem, type MenuKey } from './toolbar-dropdown';

const INDICATOR_SKELETON_ROWS = [0, 1, 2, 3, 4, 5];

// The language the author wrote in, which is not the language the row is stored
// as -- every published study is lowered to ProScript before it is saved.
const SCRIPT_LANGUAGE_LABELS: Record<IndicatorLanguage, string> = {
  proscript: 'ProScript v1',
  python: 'Python beta',
};

const SCRIPT_LANGUAGE_KINDS: Record<IndicatorLanguage, string> = {
  proscript: 'ProScript',
  python: 'Python',
};

// Built once. `localeCompare` constructs a collator per call, and this sorts ~92 names.
const NAME_COLLATOR = new Intl.Collator('en');

export interface IndicatorsDropdownProps {
  count: number;
  openMenu: MenuKey | null;
  setOpenMenu: (menu: MenuKey | null) => void;
  activeIndicators: ActiveIndicator[];
  onAddIndicator: (definitionId: string) => void;
  favoriteIndicatorIds: string[];
  onToggleFavorite: (definitionId: string) => void;
  savedProScriptIndicators: SharedProScriptIndicator[];
  sharedCatalogStatus: 'loading' | 'ready' | 'error';
  onCreateIndicator: () => void;
  onAddProScriptIndicator: (script: SharedProScriptIndicator) => void;
  /** Offered only for `script.mine` rows; the route refuses anything else. */
  onEditProScriptIndicator: (script: SharedProScriptIndicator) => void;
  onRefreshProScriptIndicators: () => void;
  /** Account-only for signed-out visitors: the trigger prompts instead of opening. */
  locked?: boolean;
  onLocked?: () => void;
}

export type IndicatorPickerCategory = 'Favorites' | 'Community' | 'Technicals' | 'Fundamentals';

export function IndicatorsDropdown({
  count,
  openMenu,
  setOpenMenu,
  activeIndicators,
  onAddIndicator,
  favoriteIndicatorIds,
  onToggleFavorite,
  savedProScriptIndicators,
  sharedCatalogStatus,
  onCreateIndicator,
  onAddProScriptIndicator,
  onEditProScriptIndicator,
  onRefreshProScriptIndicators,
  locked = false,
  onLocked,
}: IndicatorsDropdownProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [category, setCategory] = useState<IndicatorPickerCategory>('Technicals');
  const isOpen = openMenu === 'indicators';
  const favoriteIdSet = useMemo(() => new Set(favoriteIndicatorIds), [favoriteIndicatorIds]);
  const normalizedQuery = searchQuery.trim().toLowerCase();

  // This list is only ever shown while the menu is open, but it used to be filtered and
  // sorted on every render of the parent -- including every crosshair move, since the
  // chart re-renders as the pointer crosses bars. That is ~92 definitions filtered plus
  // ~600 localeCompare collations, discarded unread. Gate it on isOpen and memoize.
  const options = useMemo(() => {
    if (!isOpen || category === 'Community') return [];

    const matches = INDICATOR_DEFINITIONS.filter((definition) => {
      const matchesCategory =
        category === 'Favorites'
          ? favoriteIdSet.has(definition.id)
          : category === 'Fundamentals'
            ? definition.category === 'Fundamental'
            : definition.category !== 'Fundamental';
      if (!matchesCategory) return false;

      return (
        normalizedQuery.length === 0 ||
        definition.name.toLowerCase().includes(normalizedQuery) ||
        definition.shortName.toLowerCase().includes(normalizedQuery) ||
        definition.description.toLowerCase().includes(normalizedQuery)
      );
    });

    // Fundamentals stay grouped by statement; other categories are alphabetical like
    // TradingView. `matches` is a fresh array, so sorting it in place is safe.
    if (category !== 'Fundamentals') matches.sort((a, b) => NAME_COLLATOR.compare(a.name, b.name));
    return matches;
  }, [category, favoriteIdSet, isOpen, normalizedQuery]);

  const hasNoBuiltInMatches =
    normalizedQuery.length > 0 &&
    options.length === 0 &&
    (category === 'Technicals' || category === 'Fundamentals');

  const proScriptOptions = useMemo(
    () =>
      isOpen && category === 'Community'
        ? savedProScriptIndicators.filter(
            (script) =>
              normalizedQuery.length === 0 ||
              script.title.toLowerCase().includes(normalizedQuery) ||
              script.source.toLowerCase().includes(normalizedQuery) ||
              script.authoredSource.toLowerCase().includes(normalizedQuery)
          )
        : [],
    [category, isOpen, normalizedQuery, savedProScriptIndicators]
  );

  const closeMenu = () => {
    setOpenMenu(null);
    triggerRef.current?.focus();
  };

  const clearSearch = () => {
    setSearchQuery('');
    window.requestAnimationFrame(() => searchRef.current?.focus());
  };

  const handleTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setOpenMenu('indicators');
      onRefreshProScriptIndicators();
      window.requestAnimationFrame(() => searchRef.current?.focus());
    }
  };

  const handleItemKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    option: (typeof options)[number],
    index: number
  ) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusMenuItem('indicators', (index + 1) % options.length);
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      focusMenuItem('indicators', (index - 1 + options.length) % options.length);
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu();
      return;
    }

    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onAddIndicator(option.id);
    }
  };

  const handleProScriptItemKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    script: SharedProScriptIndicator,
    index: number
  ) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusMenuItem('indicators', (index + 1) % proScriptOptions.length);
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      focusMenuItem('indicators', (index - 1 + proScriptOptions.length) % proScriptOptions.length);
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu();
      return;
    }

    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onAddProScriptIndicator(script);
    }
  };

  useEffect(() => {
    if (isOpen) {
      window.requestAnimationFrame(() => searchRef.current?.focus());
    }
  }, [isOpen]);

  return (
    <div className="toolbar-dropdown indicator-dropdown align-right" data-open={isOpen}>
      <button
        ref={triggerRef}
        type="button"
        className="toolbar-trigger"
        aria-label={locked ? 'Indicators, account required' : `Indicators, ${count} active`}
        aria-haspopup="dialog"
        aria-expanded={locked ? false : isOpen}
        aria-controls="indicators-menu"
        data-locked={locked ? 'true' : undefined}
        onClick={() => {
          if (locked) {
            onLocked?.();
            return;
          }

          setOpenMenu(isOpen ? null : 'indicators');
          if (!isOpen) onRefreshProScriptIndicators();
        }}
        onKeyDown={locked ? undefined : handleTriggerKeyDown}
      >
        <HeaderIcon name="indicators" />
        <span className="trigger-label">Indicators</span>
        {locked ? <LockGlyph /> : <span className="indicator-count">{count}</span>}
        <span className="trigger-caret" aria-hidden="true" />
      </button>

      {isOpen && (
        <div
          className="toolbar-menu indicator-menu-panel"
          id="indicators-menu"
          role="dialog"
          aria-label="Indicators, metrics, and strategies"
          onKeyDownCapture={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              closeMenu();
            }
          }}
        >
          <div className="indicator-picker-header">
            <strong>Indicators, metrics, and strategies</strong>
            <div className="indicator-picker-header-actions">
              <button
                type="button"
                className="indicator-create-button"
                aria-label="Publish new indicator"
                onClick={onCreateIndicator}
              >
                <Plus aria-hidden="true" />
                <span>Publish indicator</span>
              </button>
              <button type="button" className="picker-close" aria-label="Close indicators" onClick={closeMenu}>
                <span aria-hidden="true" />
              </button>
            </div>
          </div>

          <label className="indicator-search">
            <span className="sr-only">Search indicators</span>
            <input
              ref={searchRef}
              type="search"
              placeholder="Search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') closeMenu();
                if (event.key === 'ArrowDown') {
                  event.preventDefault();
                  focusMenuItem('indicators', 0);
                }
              }}
            />
          </label>

          <div className="indicator-picker-body">
            <div className="indicator-category-rail" aria-label="Indicator categories">
              <span>Personal</span>
              <button
                type="button"
                className="indicator-category-button"
                data-active={category === 'Favorites'}
                aria-pressed={category === 'Favorites'}
                onClick={() => setCategory('Favorites')}
              >
                <svg className="category-glyph" viewBox="0 0 20 20" aria-hidden="true">
                  <path d="M10 2.1l2.39 4.84 5.34.78-3.86 3.77.91 5.32L10 14.3l-4.78 2.51.91-5.32-3.86-3.77 5.34-.78L10 2.1z" />
                </svg>
                Favorites
              </button>
              <button
                type="button"
                className="indicator-category-button"
                data-active={category === 'Community'}
                aria-pressed={category === 'Community'}
                onClick={() => setCategory('Community')}
              >
                Community
              </button>
              <span>Built-in</span>
              <button
                type="button"
                className="indicator-category-button"
                data-active={category === 'Technicals'}
                aria-pressed={category === 'Technicals'}
                onClick={() => setCategory('Technicals')}
              >
                Technicals
              </button>
              <button
                type="button"
                className="indicator-category-button"
                data-active={category === 'Fundamentals'}
                aria-pressed={category === 'Fundamentals'}
                onClick={() => setCategory('Fundamentals')}
              >
                Fundamentals
              </button>
            </div>

            <div className="indicator-results" role="menu" aria-label={`${category} indicators`}>
              <div className="indicator-tabs" aria-hidden="true">
                <span data-active="true">Indicators</span>
                <span>Strategies</span>
                <span>Profiles</span>
                <span>Patterns</span>
              </div>
              <span className="indicator-results-label">
                {category === 'Community' ? 'Community script name' : 'Script name'}
              </span>
              {/* Fetching is not the same as empty. The catalog used to borrow the
                  empty state's card and swap its wording, which put "No community
                  indicators yet" one render away from a list that was about to
                  arrive; rows in the list's own geometry say it plainly
                  (design/DESIGN.md § States). */}
              {category === 'Community' &&
                proScriptOptions.length === 0 &&
                sharedCatalogStatus === 'loading' && (
                  <div className="indicator-rows-skeleton" aria-busy="true">
                    {INDICATOR_SKELETON_ROWS.map((row) => (
                      <Skeleton key={row} variant="text" width={row % 2 === 0 ? 168 : 132} height={11} />
                    ))}
                    <span className="sr-only" role="status">
                      Loading community indicators
                    </span>
                  </div>
                )}
              {category === 'Community' &&
                proScriptOptions.length === 0 &&
                sharedCatalogStatus !== 'loading' && (
                <div className="indicator-favorites-empty indicator-scripts-empty">
                  <ChartNoAxesCombined aria-hidden="true" />
                  <strong>
                    {sharedCatalogStatus === 'error'
                      ? 'Community library unavailable'
                      : normalizedQuery.length === 0
                        ? 'No community indicators yet'
                        : 'No community indicators match your search'}
                  </strong>
                  <small>
                    {sharedCatalogStatus === 'error'
                      ? 'Open Indicators again to retry the shared catalog.'
                      : normalizedQuery.length === 0
                        ? 'Publish an indicator in ProScript or Python for everyone to use.'
                        : 'Try another search or publish a new indicator.'}
                  </small>
                  <button type="button" onClick={onCreateIndicator}>
                    Publish an indicator
                  </button>
                </div>
              )}
              {category === 'Favorites' && options.length === 0 && (
                <div className="indicator-favorites-empty">
                  <svg viewBox="0 0 20 20" aria-hidden="true">
                    <path d="M10 2.1l2.39 4.84 5.34.78-3.86 3.77.91 5.32L10 14.3l-4.78 2.51.91-5.32-3.86-3.77 5.34-.78L10 2.1z" />
                  </svg>
                  <strong>{normalizedQuery.length === 0 ? 'You have no favorites yet' : 'No favorites match your search'}</strong>
                  <small>Click the star next to any indicator to add it to your favorites.</small>
                </div>
              )}
              {hasNoBuiltInMatches && (
                <div className="indicator-favorites-empty indicator-scripts-empty">
                  <strong role="status">No indicators found</strong>
                  <button type="button" onClick={clearSearch}>
                    Clear search
                  </button>
                </div>
              )}
              {proScriptOptions.map((script, index) => {
                const active = activeIndicators.some(
                  (indicator) => indicator.proScript?.scriptId === script.id
                );

                return (
                  <div className="indicator-row indicator-script-row" key={script.id}>
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={active}
                      className="toolbar-menu-item indicator-menu-item"
                      data-active={active}
                      data-menu-key="indicators"
                      data-menu-value={script.id}
                      onClick={() => onAddProScriptIndicator(script)}
                      onKeyDown={(event) => handleProScriptItemKeyDown(event, script, index)}
                    >
                      <span className="menu-check" aria-hidden="true" />
                      <span className="menu-item-copy">
                        <strong>{script.title}</strong>
                        <small>
                          Community · {SCRIPT_LANGUAGE_LABELS[script.language]} ·{' '}
                          {script.pane === 'price' ? 'Price overlay' : 'Separate pane'}
                        </small>
                      </span>
                      <span className="indicator-kind">
                        {SCRIPT_LANGUAGE_KINDS[script.language]}
                      </span>
                    </button>
                    {/* Outside the row button, because the row adds the study to the
                        chart and this does something else. Never hover-revealed: on a
                        touch pointer a hover-only control does not exist at all. The
                        slot is held open on every row so the language stays a column. */}
                    {script.mine ? (
                      <button
                        type="button"
                        className="indicator-edit-toggle"
                        aria-label={`Edit ${script.title}`}
                        title="Edit this indicator"
                        onClick={(event) => {
                          event.stopPropagation();
                          onEditProScriptIndicator(script);
                        }}
                      >
                        <Pencil aria-hidden="true" />
                      </button>
                    ) : (
                      <span className="indicator-edit-slot" aria-hidden="true" />
                    )}
                  </div>
                );
              })}
              {options.map((option, index) => {
                const active = activeIndicators.some((indicator) => indicator.definitionId === option.id);
                const favorited = favoriteIdSet.has(option.id);
                const groupLabel =
                  category === 'Fundamentals' &&
                  (index === 0 || options[index - 1].description !== option.description)
                    ? option.description
                    : null;

                return (
                  <Fragment key={option.id}>
                    {groupLabel && <span className="indicator-results-label indicator-group-label">{groupLabel}</span>}
                    <div className="indicator-row" data-favorited={favorited}>
                      <button
                        type="button"
                        className="indicator-fav-toggle"
                        aria-label={
                          favorited
                            ? `Remove ${option.name} from favorites`
                            : `Add ${option.name} to favorites`
                        }
                        aria-pressed={favorited}
                        title={favorited ? 'Remove from favorites' : 'Add to favorites'}
                        onClick={(event) => {
                          event.stopPropagation();
                          onToggleFavorite(option.id);
                        }}
                      >
                        <svg viewBox="0 0 20 20" aria-hidden="true">
                          <path d="M10 2.1l2.39 4.84 5.34.78-3.86 3.77.91 5.32L10 14.3l-4.78 2.51.91-5.32-3.86-3.77 5.34-.78L10 2.1z" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={active}
                        className="toolbar-menu-item indicator-menu-item"
                        data-active={active}
                        data-menu-key="indicators"
                        data-menu-value={option.id}
                        onClick={() => onAddIndicator(option.id)}
                        onKeyDown={(event) => handleItemKeyDown(event, option, index)}
                      >
                        <span className="menu-check" aria-hidden="true" />
                        <span className="menu-item-copy">
                          <strong>{option.name}</strong>
                          <small>{option.description}</small>
                        </span>
                        <span className="indicator-kind">{option.shortName}</span>
                      </button>
                    </div>
                  </Fragment>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
