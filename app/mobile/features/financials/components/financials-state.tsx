import { useEffect, useRef } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, layout, typography } from '../../../theme/tokens';
import { FIN_COLORS } from '../lib/financials-colors';
import { finLayout, finType } from '../lib/financials-layout';

/** The 28px ring that turns every 0.9 s: no skeleton figures, as for prices. */
export function FinancialsSpinner({ size = finLayout.spinner }: { size?: number }): React.JSX.Element {
  const turn = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(turn, {
        toValue: 1,
        duration: 900,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return (): void => loop.stop();
  }, [turn]);
  const rotate = turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.spinner,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: Math.max(2, Math.round((size * finLayout.spinnerBorder) / finLayout.spinner)),
          transform: [{ rotate }],
        },
      ]}
    />
  );
}

export interface FinancialsAction {
  label: string;
  onPress: () => void;
  primary?: boolean;
}

/**
 * A data state: a spinner over 16px muted copy, or an 18/600 title over it, then 44px actions
 * (the primary one icon-filled). The web's copy.
 */
export function FinancialsState({
  spinner = false,
  title,
  copy,
  actions = [],
  testID,
}: {
  spinner?: boolean;
  title?: string;
  copy: string;
  actions?: readonly FinancialsAction[];
  testID?: string;
}): React.JSX.Element {
  return (
    <View testID={testID} style={styles.state} accessibilityRole={spinner ? 'progressbar' : undefined}>
      {spinner ? <FinancialsSpinner /> : null}
      {title ? (
        <Text style={styles.title} accessibilityRole="header">
          {title}
        </Text>
      ) : null}
      <Text style={styles.copy}>{copy}</Text>
      {actions.length > 0 ? (
        <View style={styles.actions}>
          {actions.map((action) => (
            <Pressable
              key={action.label}
              accessibilityRole="button"
              onPress={action.onPress}
              style={({ pressed }) => [
                styles.action,
                action.primary ? styles.primary : pressed ? styles.actionPressed : null,
              ]}
            >
              <Text style={[styles.actionLabel, action.primary && styles.primaryLabel]}>
                {action.label}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** One muted line in place of what has nothing to show (the web's copy). */
export function UnavailableLine({ text, testID }: { text: string; testID?: string }): React.JSX.Element {
  return (
    <Text testID={testID} style={styles.unavailable}>
      {text}
    </Text>
  );
}

const styles = StyleSheet.create({
  spinner: { borderColor: FIN_COLORS.fill, borderTopColor: FIN_COLORS.inkMuted },
  state: {
    alignItems: 'center',
    gap: finLayout.stateGap,
    paddingVertical: finLayout.statePadding,
    paddingHorizontal: layout.inset,
  },
  title: { color: FIN_COLORS.ink, fontWeight: '600', textAlign: 'center', ...finType.stateTitle },
  copy: {
    maxWidth: finLayout.stateCopyWidth,
    color: FIN_COLORS.inkMuted,
    textAlign: 'center',
    ...finType.stateCopy,
  },
  actions: { flexDirection: 'row', gap: 12 },
  action: {
    minHeight: layout.touch,
    paddingHorizontal: finLayout.actionPaddingX,
    borderRadius: layout.chipRadius,
    justifyContent: 'center',
    backgroundColor: FIN_COLORS.fill,
  },
  actionPressed: { backgroundColor: FIN_COLORS.fillHover },
  primary: { backgroundColor: colors.icon },
  actionLabel: { color: FIN_COLORS.ink, fontSize: typography.detail, fontWeight: '600' },
  primaryLabel: { color: colors.background },
  unavailable: { color: FIN_COLORS.inkMuted, ...finType.sub },
});
