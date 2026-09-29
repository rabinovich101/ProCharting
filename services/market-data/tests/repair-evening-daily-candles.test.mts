import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  contractSymbolsFor,
  formatEveningDailyVerdict,
  parseEveningRepairArgs,
  planEveningDailyRepair,
  type EveningDailyRow,
} from '../src/repair-evening-daily-candles.ts';

type YahooRow = [string, number | null, number | null, number | null, number | null, number | null];

interface YahooMeta {
  exchangeTimezoneName: string;
  exchangeName: string;
  /** Yahoo's current regular period start: every key from here on is still forming. */
  periodStart: string;
}

/** A Yahoo `1d` payload in the shape it is served, rows given as ISO keys. */
const yahooDaily = (meta: YahooMeta, rows: readonly YahooRow[]) => ({
  chart: {
    result: [
      {
        meta: {
          exchangeTimezoneName: meta.exchangeTimezoneName,
          exchangeName: meta.exchangeName,
          currentTradingPeriod: { regular: { start: Date.parse(meta.periodStart) / 1000 } },
        },
        timestamp: rows.map(([iso]) => Date.parse(iso) / 1000),
        indicators: {
          quote: [
            {
              open: rows.map((row) => row[1]),
              high: rows.map((row) => row[2]),
              low: rows.map((row) => row[3]),
              close: rows.map((row) => row[4]),
              volume: rows.map((row) => row[5]),
            },
          ],
        },
      },
    ],
    error: null,
  },
});

// Yahoo's answer for a contract it does not list (ZNV26.CBT on 2026-09-29).
const NOT_FOUND = {
  chart: { result: null, error: { code: 'Not Found', description: 'No data found, symbol may be delisted' } },
};

/** Serves each symbol's payload, `Not Found` for any other, and records the order asked. */
const yahooBySymbol = (payloads: Record<string, unknown>) => {
  const requested: string[] = [];
  const fetchDaily = async (symbol: string): Promise<unknown> => {
    requested.push(symbol);
    return payloads[symbol] ?? NOT_FOUND;
  };
  return { fetchDaily, requested };
};

// Yahoo's rows fetched 2026-09-29 09:55Z. GC=F serves Monday 09-28 as a null placeholder; its
// contracts all publish Monday, and only December's equals GC=F on the sessions around it.
const AFTER_TUESDAY = '2026-09-30T04:00:00Z';
const GOLD_META = { exchangeTimezoneName: 'America/New_York', exchangeName: 'CMX', periodStart: AFTER_TUESDAY };
const THURSDAY: YahooRow = ['2026-09-24T04:00:00Z', 4324.39990234375, 4338, 4278.2998046875, 4298, 164814];
const FRIDAY: YahooRow = ['2026-09-25T04:00:00Z', 4309.5, 4351.60009765625, 4289.2001953125, 4321.2001953125, 164814];
const TUESDAY: YahooRow = ['2026-09-29T04:00:00Z', 4150.10009765625, 4180.89990234375, 4145.2001953125, 4172.89990234375, 47351];
const GCZ26_MONDAY: YahooRow = ['2026-09-28T04:00:00Z', 4315, 4315.60009765625, 4143.10009765625, 4168.39990234375, 140092];
const GOLD: YahooRow[] = [THURSDAY, FRIDAY, ['2026-09-28T04:00:00Z', null, null, null, null, null], TUESDAY];
const GOLD_CONTRACTS: Record<string, YahooRow[]> = {
  'GCU26.CMX': [
    ['2026-09-24T04:00:00Z', 4263.60009765625, 4271.5, 4255, 4263, 205],
    ['2026-09-25T04:00:00Z', 4286.2001953125, 4287.89990234375, 4286.2001953125, 4286.2001953125, 13],
    ['2026-09-28T04:00:00Z', 4135.39990234375, 4135.39990234375, 4135.39990234375, 4135.39990234375, 13],
    ['2026-09-29T04:00:00Z', null, null, null, null, null],
  ],
  'GCV26.CMX': [
    ['2026-09-24T04:00:00Z', 4291.60009765625, 4304.5, 4246.39990234375, 4265.10009765625, 19426],
    ['2026-09-25T04:00:00Z', 4278.7001953125, 4317.5, 4256.5, 4287.7998046875, 15997],
    ['2026-09-28T04:00:00Z', 4279.7001953125, 4279.7001953125, 4113.10009765625, 4136.39990234375, 15997],
    ['2026-09-29T04:00:00Z', 4117.60009765625, 4147.2001953125, 4116.2998046875, 4141, 1674],
  ],
  'GCX26.CMX': [
    ['2026-09-24T04:00:00Z', 4306.5, 4317.10009765625, 4262.2998046875, 4281.89990234375, 648],
    ['2026-09-25T04:00:00Z', 4290.5, 4331.7001953125, 4274.7001953125, 4305.2001953125, 760],
    ['2026-09-28T04:00:00Z', 4290, 4294, 4129.2001953125, 4152.7998046875, 760],
    ['2026-09-29T04:00:00Z', 4133.7001953125, 4164.10009765625, 4131.7001953125, 4156.89990234375, 1236],
  ],
  'GCZ26.CMX': [THURSDAY, FRIDAY, GCZ26_MONDAY, TUESDAY],
};
const goldYahoo = (continuous: YahooRow[] = GOLD, meta: YahooMeta = GOLD_META, december = GOLD_CONTRACTS['GCZ26.CMX']) =>
  yahooBySymbol({
    'GC=F': yahooDaily(meta, continuous),
    ...Object.fromEntries(
      Object.entries({ ...GOLD_CONTRACTS, 'GCZ26.CMX': december }).map(([contract, rows]) => [
        contract,
        yahooDaily(meta, rows),
      ]),
    ),
  });

const storedRow = (
  venue: EveningDailyRow['venue'],
  symbol: string,
  iso: string,
  [open, high, low, close, volume]: [number, number, number, number, number],
): EveningDailyRow => ({ venue, symbol, time: Date.parse(iso), open, high, low, close, volume, sourceProvider: 'yahoo' });

// Production's GC=F row at Monday's key on 2026-09-29: Tuesday's evening from the 18:00 reopen.
const GOLD_MONDAY = storedRow('commodities', 'GC=F', '2026-09-28T04:00:00Z', [
  4150.10009765625, 4168.60009765625, 4145.2001953125, 4168.2001953125, 17577,
]);
const goldHistory = (monday: EveningDailyRow = GOLD_MONDAY): EveningDailyRow[] => [
  storedRow('commodities', 'GC=F', THURSDAY[0], THURSDAY.slice(1) as [number, number, number, number, number]),
  storedRow('commodities', 'GC=F', FRIDAY[0], FRIDAY.slice(1) as [number, number, number, number, number]),
  monday,
];

test("the stored Monday that holds Tuesday's evening is restored from the contract GC=F tracks", async () => {
  const yahoo = goldYahoo();
  const [verdict, ...rest] = await planEveningDailyRepair(goldHistory(), yahoo.fetchDaily, 0);
  assert.deepEqual(rest, [], 'Thursday and Friday match Yahoo and are not candidates');
  assert.deepEqual(verdict, {
    action: 'replace',
    row: GOLD_MONDAY,
    replacement: { time: Date.parse(GCZ26_MONDAY[0]), open: 4315, high: 4315.60009765625, low: 4143.10009765625, close: 4168.39990234375, volume: 140092 },
    contract: 'GCZ26.CMX',
    yahooRow: 'null placeholder',
    previousKey: Date.parse(FRIDAY[0]),
    nextSession: { time: Date.parse(TUESDAY[0]), open: 4150.10009765625, high: 4180.89990234375, low: 4145.2001953125, close: 4172.89990234375, volume: 47351 },
  });
  // September, October and November publish a Monday too; none equals GC=F around it.
  assert.deepEqual(yahoo.requested, ['GC=F', 'GCU26.CMX', 'GCV26.CMX', 'GCX26.CMX', 'GCZ26.CMX']);
  assert.equal(
    formatEveningDailyVerdict(verdict!),
    '[repair-evening-daily] replace commodities:GC=F 2026-09-28T04:00:00.000Z (Mon, 09/28/2026, 00:00 New York) ' +
      'stored O=4150.10009765625 H=4168.60009765625 L=4145.2001953125 C=4168.2001953125 V=17577 source=yahoo; ' +
      'Yahoo GC=F: null placeholder; stored is a prefix of the next session 2026-09-29T04:00:00.000Z ' +
      '(O=4150.10009765625 H=4180.89990234375 L=4145.2001953125 C=4172.89990234375 V=47351); ' +
      'GCZ26.CMX has O=4315 H=4315.60009765625 L=4143.10009765625 C=4168.39990234375 V=140092 and equals GC=F ' +
      'on 2026-09-25T04:00:00.000Z and 2026-09-29T04:00:00.000Z',
  );
});

test('a weekday row is kept unless every condition is proven', async () => {
  const keep = async (yahoo: ReturnType<typeof yahooBySymbol>, monday: EveningDailyRow = GOLD_MONDAY) => {
    const verdicts = await planEveningDailyRepair(goldHistory(monday), yahoo.fetchDaily, 0);
    assert.equal(verdicts.length, 1);
    assert.equal(verdicts[0]?.action, 'keep');
    return verdicts[0]?.action === 'keep' ? verdicts[0].reason : '';
  };

  // Tuesday is still forming at 09:55Z, so neither neighbour is final yet.
  const forming = goldYahoo(GOLD, { ...GOLD_META, periodStart: TUESDAY[0] });
  assert.match(await keep(forming), /next session 2026-09-29T04:00:00.000Z is still forming/);
  assert.deepEqual(forming.requested, ['GC=F'], 'no contract is asked about before the proof can hold');

  // Already restored: a rerun after --apply plans nothing.
  const restored = storedRow('commodities', 'GC=F', GCZ26_MONDAY[0], GCZ26_MONDAY.slice(1) as [number, number, number, number, number]);
  assert.match(await keep(goldYahoo(), restored), /not a prefix of the next session/);
  // Tuesday's range and volume but another open, or Tuesday's open with more than it traded.
  const prefix = GOLD_MONDAY;
  for (const [field, value] of [['open', 4151], ['high', 4181], ['low', 4145], ['volume', 47352]] as const) {
    assert.match(await keep(goldYahoo(), { ...prefix, [field]: value }), /not a prefix/, field);
  }

  // December rolled in at the key: it equals GC=F before Monday but not after it.
  const rolled = [THURSDAY, FRIDAY, GCZ26_MONDAY, [TUESDAY[0], 4151, 4180.89990234375, 4145.2001953125, 4172.89990234375, 47351] as YahooRow];
  assert.match(await keep(goldYahoo(GOLD, GOLD_META, rolled)), /no contract equals GC=F on 2026-09-25T04:00:00.000Z and 2026-09-29T04:00:00.000Z \(tried GCU26.CMX, .*GCQ27.CMX\)/);
  // ...or rolled out of it: equal after Monday but not before.
  const rolledOut = [THURSDAY, [FRIDAY[0], 4309.5, 4351.60009765625, 4289.2001953125, 4321.2001953125, 164815] as YahooRow, GCZ26_MONDAY, TUESDAY];
  assert.match(await keep(goldYahoo(GOLD, GOLD_META, rolledOut)), /no contract equals/);

  // A contract row that is not a candle is never written.
  const broken = [THURSDAY, FRIDAY, [GCZ26_MONDAY[0], 4315, 4300, 4143.1, 4168.4, 140092] as YahooRow, TUESDAY];
  assert.match(await keep(goldYahoo(GOLD, GOLD_META, broken)), /no contract equals/);

  // Nothing valued after the key: the day is unproven.
  assert.match(await keep(goldYahoo(GOLD.slice(0, 3))), /unproven/);

  // DX-Y.NYB is an index with no contract to read the day from.
  const dollar = yahooBySymbol({
    'DX-Y.NYB': yahooDaily({ ...GOLD_META, exchangeName: 'NYB' }, [
      ['2026-09-25T04:00:00Z', 101.26999664306641, 101.30999755859375, 100.87000274658203, 100.97000122070312, 0],
      ['2026-09-28T04:00:00Z', null, null, null, null, null],
      ['2026-09-29T04:00:00Z', 101.19400024414062, 101.43499755859375, 101.177001953125, 101.42900085449219, 0],
    ]),
  });
  const [dollarVerdict] = await planEveningDailyRepair(
    [storedRow('forex', 'DX-Y.NYB', '2026-09-28T04:00:00Z', [101.19400024414062, 101.3, 101.2, 101.25, 0])],
    dollar.fetchDaily,
    0,
  );
  assert.equal(dollarVerdict?.action === 'keep' && dollarVerdict.reason, 'no futures contract to restore it from');
});

test('rows Yahoo publishes, and listings off New York time, are not candidates', async () => {
  const valued = goldYahoo([THURSDAY, FRIDAY, GCZ26_MONDAY, TUESDAY]);
  assert.deepEqual(await planEveningDailyRepair(goldHistory(), valued.fetchDaily, 0), []);
  assert.deepEqual(valued.requested, ['GC=F']);

  const london = goldYahoo(GOLD, { ...GOLD_META, exchangeTimezoneName: 'Europe/London' });
  assert.deepEqual(await planEveningDailyRepair(goldHistory(), london.fetchDaily, 0), []);

  const missing = yahooBySymbol({});
  const [verdict] = await planEveningDailyRepair([GOLD_MONDAY], missing.fetchDaily, 0);
  assert.equal(verdict?.action === 'keep' && verdict.reason, 'Yahoo returned no daily rows');
});

test("a continuous future's contracts are its root, month code and year on its exchange", () => {
  const monday = Date.parse('2026-09-28T04:00:00Z');
  const contracts = contractSymbolsFor('GC=F', 'CMX', monday);
  assert.equal(contracts.length, 12);
  assert.deepEqual(contracts.slice(0, 5), ['GCU26.CMX', 'GCV26.CMX', 'GCX26.CMX', 'GCZ26.CMX', 'GCF27.CMX']);
  assert.equal(contracts.at(-1), 'GCQ27.CMX');
  // The month is New York's: 2026-10-01T02:00Z is still September 30 there.
  assert.equal(contractSymbolsFor('ZN=F', 'CBT', Date.parse('2026-10-01T02:00:00Z'))[0], 'ZNU26.CBT');
  assert.deepEqual(contractSymbolsFor('DX-Y.NYB', 'NYB', monday), []);
  assert.deepEqual(contractSymbolsFor('GC=F', undefined, monday), []);
  assert.deepEqual(contractSymbolsFor('GC=F', 'CMX/../x', monday), []);
});

test('the repair is a dry run over every Yahoo venue unless told otherwise', () => {
  assert.deepEqual(parseEveningRepairArgs([]), {
    apply: false,
    venues: ['stocks', 'indices', 'forex', 'commodities', 'bonds'],
  });
  assert.deepEqual(parseEveningRepairArgs(['--venue=commodities', '--apply']), {
    apply: true,
    venues: ['commodities'],
  });
  assert.throws(() => parseEveningRepairArgs(['--venue=crypto']), /--venue must be one of/);
  assert.throws(() => parseEveningRepairArgs(['--apply', '--apply']), /Duplicate option/);
  assert.throws(() => parseEveningRepairArgs(['--apply=yes']), /Unknown or malformed option/);
});
