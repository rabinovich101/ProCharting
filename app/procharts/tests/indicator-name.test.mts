import assert from 'node:assert/strict';

import { readIndicatorName } from '../features/indicators/indicatorName.ts';
import { DEFAULT_PYTHON_INDICATOR_SOURCE } from '../features/indicators/pythonIndicator.ts';
import { DEFAULT_PROSCRIPT_INDICATOR_SOURCE } from '../lib/strategy.ts';

// Both shipped examples must read back, or the editor's footer would open blank on
// the very source the dialog puts in front of the author.
assert.equal(readIndicatorName(DEFAULT_PROSCRIPT_INDICATOR_SOURCE), 'EMA ribbon');
assert.equal(readIndicatorName(DEFAULT_PYTHON_INDICATOR_SOURCE), 'EMA ribbon');

// Every declaration form the two compilers accept.
assert.equal(readIndicatorName('indicator "Momentum"'), 'Momentum');
assert.equal(readIndicatorName("indicator 'Momentum'"), 'Momentum');
assert.equal(readIndicatorName('indicator("Momentum")'), 'Momentum');
assert.equal(readIndicatorName('indicator("Momentum", overlay=False)'), 'Momentum');
assert.equal(readIndicatorName('  indicator  "Momentum"  # names it'), 'Momentum');
assert.equal(
  readIndicatorName('# ProScript v1\nindicator "Range strength"\nplot close'),
  'Range strength',
);

// A commented-out declaration is not a declaration, and neither is a bare word.
assert.equal(readIndicatorName('# indicator "Momentum"\nplot close'), null);
assert.equal(readIndicatorName('indicator\nplot close'), null);
assert.equal(readIndicatorName('indicator ""'), null);
assert.equal(readIndicatorName('plot close'), null);
assert.equal(readIndicatorName(''), null);

// The compiler rejects a second declaration; until it runs, the first is the name
// on screen -- reading the last one would show a name that can never be published.
assert.equal(readIndicatorName('indicator "First"\nindicator "Second"'), 'First');

console.log('Indicator name readout passed');
