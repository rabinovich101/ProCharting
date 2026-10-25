import { useEffect, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';

import { layout } from '../../../theme/tokens';
import { FIN_COLORS } from '../lib/financials-colors';
import { finLayout, finType } from '../lib/financials-layout';

interface PillBox {
  x: number;
  width: number;
}

/**
 * A row of 34px pills scrolling sideways under the screen's edges: the Financials sections, and
 * the statements above the Statements table. A chosen pill outside the view scrolls to the centre
 * between the inset and the right edge; one already in view stays put. Each pill's touch area is
 * 44 tall, so the row reserves 5 above and below and gives them back.
 */
export function FinancialsPills<T extends string>({
  items,
  selected,
  onPillSelect,
  accessibilityLabel,
  testIDPrefix,
}: {
  items: readonly { id: T; label: string }[];
  selected: T;
  onPillSelect: (id: T) => void;
  accessibilityLabel: string;
  testIDPrefix: string;
}): React.JSX.Element {
  const scrollRef = useRef<ScrollView>(null);
  const boxesRef = useRef(new Map<T, PillBox>());
  const scrollXRef = useRef(0);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [measured, setMeasured] = useState(0);

  useEffect(() => {
    const box = boxesRef.current.get(selected);
    if (!box || viewportWidth === 0) return;
    const left = box.x - scrollXRef.current;
    if (left >= 0 && left + box.width <= viewportWidth) return;
    const target = box.x + box.width / 2 - (layout.inset + viewportWidth) / 2;
    scrollRef.current?.scrollTo({ x: Math.max(0, target), animated: false });
  }, [selected, viewportWidth, measured]);

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    scrollXRef.current = event.nativeEvent.contentOffset.x;
  };

  return (
    <ScrollView
      ref={scrollRef}
      horizontal
      showsHorizontalScrollIndicator={false}
      onScroll={handleScroll}
      scrollEventThrottle={16}
      onLayout={(event) => setViewportWidth(event.nativeEvent.layout.width)}
      style={styles.row}
      contentContainerStyle={styles.content}
      accessibilityRole="tablist"
      accessibilityLabel={accessibilityLabel}
    >
      {items.map((item) => {
        const isSelected = item.id === selected;
        return (
          <Pressable
            key={item.id}
            testID={`${testIDPrefix}-${item.id}`}
            accessibilityRole="tab"
            accessibilityState={{ selected: isSelected }}
            aria-selected={isSelected}
            hitSlop={{ top: finLayout.pillHitSlop, bottom: finLayout.pillHitSlop }}
            onPress={() => onPillSelect(item.id)}
            onLayout={(event: LayoutChangeEvent) => {
              const { x, width } = event.nativeEvent.layout;
              boxesRef.current.set(item.id, { x, width });
              if (isSelected) setMeasured((count) => count + 1);
            }}
            style={({ pressed }) => [
              styles.pill,
              isSelected ? styles.pillSelected : pressed ? styles.pillPressed : null,
            ]}
          >
            <Text style={[styles.label, isSelected && styles.labelSelected]} numberOfLines={1}>
              {item.label}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  row: { flexGrow: 0, marginVertical: -finLayout.pillHitSlop },
  content: {
    gap: finLayout.pillGap,
    paddingHorizontal: layout.inset,
    paddingVertical: finLayout.pillHitSlop,
  },
  pill: {
    height: finLayout.pillHeight,
    borderRadius: finLayout.pillHeight / 2,
    paddingHorizontal: finLayout.pillPaddingX,
    justifyContent: 'center',
    backgroundColor: FIN_COLORS.fill,
  },
  pillPressed: { backgroundColor: FIN_COLORS.fillHover },
  pillSelected: { backgroundColor: FIN_COLORS.pillActiveBg },
  label: { color: FIN_COLORS.ink, ...finType.pill },
  labelSelected: { color: FIN_COLORS.pillActiveInk },
});
