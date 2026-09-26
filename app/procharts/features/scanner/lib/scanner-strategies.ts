import { scannerProScriptSignalOfShape } from '@/lib/scanner';
import { compileProScriptIndicator } from '@/lib/strategy';

import { filterFieldMatchesSearch } from './scanner-config';

/**
 * Whether a published Community study is a strategy the scanner can screen.
 *
 * A strategy draws at least one buy or sell `plotshape` marker, read with the same contract the
 * snapshot worker computes signals with. A study that only plots lines is left out: the signal
 * filter could never match it.
 *
 * Takes a source the library has already compiled, so compiling it again does not throw.
 */
export const isScannerStrategySource = (source: string): boolean =>
  compileProScriptIndicator(source).shapes.some(
    (shape) => scannerProScriptSignalOfShape(shape.shape) !== undefined,
  );

/**
 * A strategy is found by its own title, or by the filter's name ("strategy", "signal"), so the
 * catalog search reaches the group the way it reaches any other filter.
 */
export const scannerStrategyMatchesSearch = (title: string, search: string): boolean => {
  const needle = search.trim().toLocaleLowerCase();
  if (!needle) return true;
  return (
    title.toLocaleLowerCase().includes(needle) ||
    filterFieldMatchesSearch('proscriptSignal', search)
  );
};
