import { View } from 'react-native';

import type { FinancialsTabBodyProps } from '../../../../procharts/features/financials/types.ts';

/**
 * The Dividends pill's body. A stub that draws nothing until wave 6 package C3 replaces it; the
 * name, props and testID are final.
 */
export function DividendsBody(_props: FinancialsTabBodyProps): React.JSX.Element {
  return <View testID="financials-dividends" />;
}
