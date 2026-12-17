import assert from 'node:assert/strict';
import { test } from 'node:test';

import { resolveHomeExchanges } from '../src/home-listings.ts';
import type { ForeignListing } from '../src/tradingview.ts';

const listing = (
  isin: string,
  exchange: string,
  market: string,
  country: string | null,
  isPrimary = false,
): ForeignListing => ({ isin, exchange, market, country, isPrimary });

const share = (symbol: string, isin: string | null, country: string | null, instrumentType = 'stock') => ({
  symbol,
  instrumentType,
  country,
  isin,
});

/**
 * Each market's own companies, primary there: what tells the resolver that `israel` is Israel's
 * market and `germany` Germany's. Hong Kong's primary listings are mostly Hong Kong companies with
 * a large Chinese minority, as the provider's table has it.
 */
const LOCAL_LISTINGS: ForeignListing[] = [
  listing('IL-LOCAL-1', 'TASE', 'israel', 'Israel', true),
  listing('IL-LOCAL-2', 'TASE', 'israel', 'Israel', true),
  listing('DE-LOCAL-1', 'XETR', 'germany', 'Germany', true),
  listing('DE-LOCAL-2', 'XETR', 'germany', 'Germany', true),
  listing('CA-LOCAL-1', 'TSX', 'canada', 'Canada', true),
  listing('HK-LOCAL-1', 'HKEX', 'hongkong', 'Hong Kong', true),
  listing('HK-LOCAL-2', 'HKEX', 'hongkong', 'Hong Kong', true),
  listing('HK-LOCAL-3', 'HKEX', 'hongkong', 'China', true),
];

test('a share is dual-listed where its ISIN trades at home or as the primary listing', () => {
  const homeExchanges = resolveHomeExchanges(
    [
      // Tower Semiconductor: primary on NASDAQ, at home in Tel Aviv.
      share('TSEM', 'IL0010823792', 'Israel'),
      // Teva: the Tel Aviv listing is the primary one as well.
      share('TEVA', 'IL0006290147', 'Israel'),
      // Tencent's OTC share: a Chinese company whose primary listing is Hong Kong.
      share('TCTZF', 'KYG875721634', 'China'),
      // Energy Fuels: a US company whose primary listing is Toronto.
      share('UUUU', 'CA2926717083', 'United States'),
    ],
    [
      ...LOCAL_LISTINGS,
      listing('IL0010823792', 'TASE', 'israel', 'Israel'),
      listing('IL0010823792', 'GETTEX', 'germany', 'Israel'),
      listing('IL0006290147', 'TASE', 'israel', 'Israel', true),
      listing('KYG875721634', 'HKEX', 'hongkong', 'China', true),
      listing('CA2926717083', 'TSX', 'canada', 'United States', true),
    ],
  );
  assert.deepEqual(
    [...homeExchanges].sort(),
    [
      ['TCTZF', 'HKEX'],
      ['TEVA', 'TASE'],
      ['TSEM', 'TASE'],
      ['UUUU', 'TSX'],
    ],
  );
});

test('a mirror venue is not a second listing', () => {
  const homeExchanges = resolveHomeExchanges(
    [
      // Check Point: Israeli, listed on NASDAQ alone; German venues only mirror it.
      share('CHKP', 'IL0010824113', 'Israel'),
      // Apple on a German venue, and a US company with a secondary listing in Tel Aviv, which
      // nothing tells from a mirror.
      share('AAPL', 'US0378331005', 'United States'),
      share('ORA', 'US6866881021', 'United States'),
      share('NONE', 'US0000000001', 'United States'),
    ],
    [
      ...LOCAL_LISTINGS,
      listing('IL0010824113', 'GETTEX', 'germany', 'Israel'),
      listing('US0378331005', 'XETR', 'germany', 'United States'),
      listing('US6866881021', 'TASE', 'israel', 'United States'),
    ],
  );
  assert.deepEqual([...homeExchanges], []);
});

test('receipts, funds and shares without an ISIN or a country are not matched by guesswork', () => {
  const homeExchanges = resolveHomeExchanges(
    [
      // A receipt's ISIN is its own; were it to collide, the type still rules it out.
      share('NICE', 'IL0002730112', 'Israel', 'dr'),
      share('EIS', 'IL0002730112', 'Israel', 'fund'),
      share('NOISIN', null, 'Israel'),
      // No country: only a primary listing can place the share.
      share('NOWHERE', 'IL0000000009', null),
      share('PRIMARY', 'IL0000000010', null),
    ],
    [
      ...LOCAL_LISTINGS,
      listing('IL0002730112', 'TASE', 'israel', 'Israel', true),
      listing('IL0000000009', 'TASE', 'israel', null),
      listing('IL0000000010', 'TASE', 'israel', null, true),
    ],
  );
  assert.deepEqual([...homeExchanges], [['PRIMARY', 'TASE']]);
});

test('the primary listing names the home exchange, then the exchange name', () => {
  const listings = [
    ...LOCAL_LISTINGS,
    listing('CA7800871021', 'TSX', 'canada', 'Canada', true),
    listing('CA7800871021', 'NEO', 'canada', 'Canada'),
    listing('CA82509L1076', 'TSX', 'canada', 'Canada'),
    listing('CA82509L1076', 'NEO', 'canada', 'Canada'),
  ];
  const rows = [share('RY', 'CA7800871021', 'Canada'), share('SHOP', 'CA82509L1076', 'Canada')];
  const expected = [
    ['RY', 'TSX'],
    ['SHOP', 'NEO'],
  ];
  assert.deepEqual([...resolveHomeExchanges(rows, listings)], expected);
  assert.deepEqual(
    [...resolveHomeExchanges(rows, [...listings].reverse())],
    expected,
    'the answer does not depend on the order the provider sent the rows in',
  );
});
