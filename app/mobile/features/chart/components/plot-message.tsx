import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, layout, typography } from '../../../theme/tokens';
import type { ChartStatus } from '../types/chart';

/** The plot's loading, empty and error copy, centred over wherever the candles go. */
export function PlotMessage({
  status,
  unsupported,
  onRetry,
}: {
  status: ChartStatus;
  unsupported: boolean;
  onRetry: () => void;
}): React.JSX.Element | null {
  const message = unsupported
    ? 'No price history for this symbol.'
    : status === 'loading'
      ? 'Loading chart…'
      : status === 'empty'
        ? 'No price history for this timeframe.'
        : status === 'error'
          ? 'Chart unavailable.'
          : null;
  if (!message) return null;
  return (
    <View style={styles.message} pointerEvents="box-none">
      {status === 'loading' && !unsupported ? <ActivityIndicator color={colors.muted} /> : null}
      <Text testID="chart-message" style={styles.messageText}>
        {message}
      </Text>
      {status === 'error' && !unsupported ? (
        <Pressable
          testID="chart-retry"
          accessibilityRole="button"
          accessibilityLabel="Retry loading the chart"
          onPress={onRetry}
          style={({ pressed }) => [styles.retry, pressed && styles.pressed]}
        >
          <Text style={styles.retryText}>Retry</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  message: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: layout.gap,
    paddingHorizontal: layout.inset,
  },
  messageText: { color: colors.muted, fontSize: typography.detail, textAlign: 'center' },
  retry: {
    minHeight: layout.touch,
    justifyContent: 'center',
    paddingHorizontal: 8,
    borderRadius: 14,
  },
  pressed: { backgroundColor: colors.selected },
  retryText: { color: colors.foreground, fontSize: typography.caption, fontWeight: '600' },
});
