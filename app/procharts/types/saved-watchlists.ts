/** Account-owned watchlist data shared by the website and native application. */
export interface SavedWatchlistSection {
  id: string;
  name: string;
  collapsed: boolean;
  symbols: string[];
}

export interface SavedWatchlist {
  id: string;
  name: string;
  shared: boolean;
  createdAt: number;
  updatedAt: number;
  sections: SavedWatchlistSection[];
}

export interface SavedWatchlists {
  lists: SavedWatchlist[];
  activeId: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

/** Reject an unreadable snapshot as a whole so malformed data cannot silently erase lists. */
export const parseSavedWatchlists = (value: unknown): SavedWatchlists | null => {
  if (!isRecord(value) || !Array.isArray(value.lists)) return null;
  if (value.activeId !== null && typeof value.activeId !== 'string') return null;

  const lists: SavedWatchlist[] = [];
  const listIds = new Set<string>();
  for (const list of value.lists) {
    if (
      !isRecord(list) ||
      !isText(list.id) ||
      !isText(list.name) ||
      typeof list.shared !== 'boolean' ||
      typeof list.createdAt !== 'number' ||
      !Number.isFinite(list.createdAt) ||
      typeof list.updatedAt !== 'number' ||
      !Number.isFinite(list.updatedAt) ||
      !Array.isArray(list.sections) ||
      listIds.has(list.id)
    )
      return null;

    const sections: SavedWatchlistSection[] = [];
    const sectionIds = new Set<string>();
    for (const section of list.sections) {
      if (
        !isRecord(section) ||
        !isText(section.id) ||
        typeof section.name !== 'string' ||
        typeof section.collapsed !== 'boolean' ||
        !Array.isArray(section.symbols) ||
        !section.symbols.every(isText) ||
        sectionIds.has(section.id)
      )
        return null;
      sectionIds.add(section.id);
      sections.push({
        id: section.id,
        name: section.name,
        collapsed: section.collapsed,
        symbols: [...section.symbols],
      });
    }
    listIds.add(list.id);
    lists.push({
      id: list.id,
      name: list.name,
      shared: list.shared,
      createdAt: list.createdAt,
      updatedAt: list.updatedAt,
      sections,
    });
  }
  const activeId =
    typeof value.activeId === 'string' && listIds.has(value.activeId)
      ? value.activeId
      : (lists[0]?.id ?? null);
  return { lists, activeId };
};
