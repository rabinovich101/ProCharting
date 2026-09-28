-- What the chart's details pane needs to show a fund the way TradingView does: which block to
-- render (an ETF's "Returns" or a stock's "Performance") and, for an ETF, the NAV total returns
-- behind its Price | Total toggle. Both columns are written by the 6h identity pass
-- (`upsertSymbolDirectory`), which overwrites them rather than coalescing them.
--
-- instrument_typespecs
--
-- TradingView's subtype tokens (`etf`, `closedend`, `unit`, `reit`, `common`, `preferred`). The
-- details pane applies TradingView's own ETF rule, which reads the type and these together:
-- `instrument_type = 'fund'` alone also covers closed-end funds, unit trusts and a REIT, so it
-- cannot tell an ETF from them. Yahoo's quote type cannot stand in either: it labels some
-- TradingView ETFs as equities and at least one OTC common stock as a mutual fund.
--
-- Why no default: NULL means "no pass has written this row since the column was added", which is
-- every existing row until the first refresh after deploy. A row the provider sent no tokens for
-- (every depositary receipt) is stored as an empty array, not NULL.
--
-- nav_total_return
--
-- Price returns come from our own daily bars; total returns cannot: they are a NAV series with
-- distributions reinvested, published by the fund's data provider, and no OHLC series reproduces
-- them (IBIT's 3Y total return is -10.79% while its 3Y price return is +70.26%). This column is
-- that supply.
--
-- Why a jsonb object rather than six columns: the six periods (1M, 3M, YTD, 1Y, 3Y, 5Y) are only
-- ever read and written together, by one writer and one reader, and are null together for every
-- stock and depositary receipt -- roughly two thirds of the table.
--
-- Why no default: a default would give every existing row a value the provider never sent, and the
-- details pane hides the Total toggle only when this is null. Null means "no NAV series", which is
-- the truth for every row until the directory pass writes it.
--
-- Why the identity pass and not the 48h classification pass: the figures move every trading day,
-- so the classification cadence would serve them two days stale. The pass overwrites the column
-- because a stale return is a wrong number, while a missing one is shown as missing.

alter table public.symbol_directory add column if not exists instrument_typespecs text[];
alter table public.symbol_directory add column if not exists nav_total_return jsonb;

comment on column public.symbol_directory.instrument_typespecs is
  'TradingView typespecs (e.g. {etf}, {closedend}, {common}); empty for depositary receipts. Read with instrument_type for the ETF rule. Null until the identity pass writes the row. Refreshed with identity.';
comment on column public.symbol_directory.nav_total_return is
  'TradingView nav_total_return.{1M,3M,YTD,1Y,3Y,5Y} in percent, keyed by period; each value a number or null. Null when the provider has none (every stock). Refreshed with identity.';
