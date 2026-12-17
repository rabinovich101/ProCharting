-- Where else a US-listed ordinary share trades, for the scanner's Listing type filter.
--
-- TradingView's `type` already separates a depositary receipt (`dr`) from an ordinary share
-- (`stock`), and `instrument_type` stores it. It does not say whether an ordinary share is also
-- listed abroad: Tower Semiconductor is a `stock` whose primary listing is NASDAQ, and it trades in
-- Tel Aviv under the same ISIN. The 6h identity pass (`upsertSymbolDirectory`) answers that from
-- the provider's global listing table and writes both columns.
--
-- home_exchange
--
-- The foreign exchange a `stock` row's ISIN also trades on, when that listing is the security's
-- primary one or sits in the company's home country. German, Polish and Mexican venues mirror
-- thousands of US shares; neither rule matches a mirror. Null for a share with no such listing,
-- for every depositary receipt (its ISIN is the receipt's, not the share's) and for every fund.
--
-- listings_fetched_at
--
-- When a pass last checked the row against the global table. Null means no pass has: the scanner
-- then reports no listing type for a share instead of calling it US-only. A pass whose global
-- fetch failed leaves both columns as they were.
--
-- Nullable with no default, so adding them changes only the catalog. Guarded by the catalog rather
-- than `add column if not exists`, which takes an ACCESS EXCLUSIVE lock before it checks, on every
-- replay (as in 048 and 053). One `do` block is one statement, so both columns land or neither
-- does; the migration runner bounds the lock wait.

do $$
begin
  if not exists (
    select 1 from pg_attribute
     where attrelid = 'public.symbol_directory'::regclass
       and attname = 'home_exchange' and not attisdropped
  ) then
    alter table public.symbol_directory add column home_exchange text;

    comment on column public.symbol_directory.home_exchange is
      'Foreign exchange (e.g. TASE) where a stock row''s ISIN also trades as its primary or home-country listing. Null when there is none, and for every depositary receipt and fund. Written by the identity pass.';
  end if;

  if not exists (
    select 1 from pg_attribute
     where attrelid = 'public.symbol_directory'::regclass
       and attname = 'listings_fetched_at' and not attisdropped
  ) then
    alter table public.symbol_directory add column listings_fetched_at timestamptz;

    comment on column public.symbol_directory.listings_fetched_at is
      'When the identity pass last checked home_exchange against the global listing table. Null until a pass has.';
  end if;
end $$;
