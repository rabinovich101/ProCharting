import type { SymbolDirectoryRow } from './db.ts';
import type { ForeignListing } from './tradingview.ts';

/**
 * The country each foreign market belongs to: the one most of its primary listings report.
 *
 * The provider names a listing's market by a code (`israel`, `uk`, `rsa`) and a company's country
 * by a name (`Israel`, `United Kingdom`, `South Africa`), with no column joining the two. Primary
 * listings are local companies almost everywhere (Hong Kong, the lowest, is 55% Hong Kong against
 * 40% China), so the table derives itself and follows a market the provider adds. A tie goes to
 * the name that sorts first, so two passes over the same table agree.
 */
const resolveMarketCountries = (listings: readonly ForeignListing[]): Map<string, string> => {
  const tallies = new Map<string, Map<string, number>>();
  for (const listing of listings) {
    if (!listing.isPrimary || listing.country === null) continue;
    const tally = tallies.get(listing.market) ?? new Map<string, number>();
    tally.set(listing.country, (tally.get(listing.country) ?? 0) + 1);
    tallies.set(listing.market, tally);
  }
  const marketCountries = new Map<string, string>();
  for (const [market, tally] of tallies) {
    const [country] = Array.from(tally).sort(
      ([nameA, countA], [nameB, countB]) => countB - countA || nameA.localeCompare(nameB),
    )[0];
    marketCountries.set(market, country);
  }
  return marketCountries;
};

/**
 * The foreign exchange each US-listed ordinary share also trades on, keyed by symbol. A share with
 * no entry has no such listing.
 *
 * A listing counts when it carries the share's ISIN and is either the security's primary listing
 * or on a market in the company's home country. Tower Semiconductor is primary on NASDAQ and at
 * home in Tel Aviv; Tencent's OTC share is at home in China and primary in Hong Kong. German,
 * Polish and Mexican venues list thousands of US shares under the same ISIN, and neither rule
 * matches those mirrors. A US company whose only other listing is a secondary one abroad is not
 * found: nothing tells that listing from a mirror.
 *
 * Depositary receipts and funds are skipped. A receipt's ISIN is its own, so it never matches the
 * share it represents; `instrument_type` already says what it is.
 */
export const resolveHomeExchanges = (
  rows: ReadonlyArray<Pick<SymbolDirectoryRow, 'symbol' | 'instrumentType' | 'country' | 'isin'>>,
  listings: readonly ForeignListing[],
): Map<string, string> => {
  const marketCountries = resolveMarketCountries(listings);
  const listingsByIsin = new Map<string, ForeignListing[]>();
  for (const listing of listings) {
    const sameShare = listingsByIsin.get(listing.isin);
    if (sameShare) sameShare.push(listing);
    else listingsByIsin.set(listing.isin, [listing]);
  }

  const homeExchanges = new Map<string, string>();
  for (const row of rows) {
    if (row.instrumentType !== 'stock' || row.isin === null) continue;
    const homeListings = (listingsByIsin.get(row.isin) ?? []).filter(
      (listing) =>
        listing.isPrimary ||
        (row.country !== null && marketCountries.get(listing.market) === row.country),
    );
    if (homeListings.length === 0) continue;
    // The primary listing names the share's home; the exchange name settles the rest.
    const [home] = homeListings.sort(
      (listingA, listingB) =>
        Number(listingB.isPrimary) - Number(listingA.isPrimary) ||
        listingA.exchange.localeCompare(listingB.exchange),
    );
    homeExchanges.set(row.symbol, home.exchange);
  }
  return homeExchanges;
};
