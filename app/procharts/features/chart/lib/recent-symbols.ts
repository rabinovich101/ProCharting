// Enough for two full 16-pane layouts. Active symbols always take priority.
const RECENT_SYMBOL_LIMIT = 32;

export function retainRecentSymbols<T>(entries: Map<string, T>, active: readonly string[]) {
  for (const symbol of active) {
    const entry = entries.get(symbol);
    if (entry === undefined) continue;
    entries.delete(symbol);
    entries.set(symbol, entry);
  }
  for (const symbol of entries.keys()) {
    if (entries.size <= RECENT_SYMBOL_LIMIT || active.includes(symbol)) break;
    entries.delete(symbol);
  }
}
