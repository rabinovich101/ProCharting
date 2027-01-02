import { useEffect, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import {
  createPriceTick,
  nextPriceTick,
  PRICE_FLASH_MS,
} from '../../../../procharts/features/chart/lib/price-tick.ts';
import { colors, typography } from '../../../theme/tokens';
import type { FlashPriceProps } from '../types/component-props';

/**
 * A row's price showing its last move: the whole number takes the direction's colour for
 * `PRICE_FLASH_MS`, then only the changed digits keep it (design/DESIGN.md § Price flash).
 */
export function FlashPrice({ value, text, reduceMotion }: FlashPriceProps): React.JSX.Element {
  const [tick, setTick] = useState(() => createPriceTick(value, text));
  const [settledId, setSettledId] = useState(0);
  const current = nextPriceTick(tick, value, text);
  // Adjusted while rendering, so the new digits never paint once in the old colours.
  if (current !== tick) setTick(current);

  const { id, direction, changedFrom } = current;
  useEffect(() => {
    if (direction === null) return;
    const timer = setTimeout(() => setSettledId(id), PRICE_FLASH_MS);
    return (): void => clearTimeout(timer);
  }, [id, direction]);

  const color =
    direction === 'up' ? colors.positive : direction === 'down' ? colors.negative : undefined;
  const lit = color !== undefined && id !== settledId && !reduceMotion;
  return (
    <Text
      testID="quote-price"
      numberOfLines={1}
      adjustsFontSizeToFit
      minimumFontScale={0.8}
      style={[styles.price, lit && { color }]}
    >
      {text.slice(0, changedFrom)}
      {color ? (
        <Text testID="quote-price-tail" style={{ color }}>
          {text.slice(changedFrom)}
        </Text>
      ) : null}
    </Text>
  );
}

const styles = StyleSheet.create({
  // Native auto-fit needs natural line heights; a fixed height can shrink a new quote to 4px.
  price: {
    width: '100%',
    textAlign: 'right',
    color: colors.foreground,
    fontSize: typography.label,
    fontVariant: ['tabular-nums'],
  },
});
