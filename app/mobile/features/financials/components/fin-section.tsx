import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { layout } from '../../../theme/tokens';
import { FIN_COLORS } from '../lib/financials-colors';
import { finLayout, finType } from '../lib/financials-layout';
import { FinancialsGlyph } from './financials-glyph';

/**
 * A tab's body under the pills: sections 32 under them and 48 apart, 32 of room at the end.
 */
export function FinBody({ children }: { children: ReactNode }): React.JSX.Element {
  return <View style={styles.body}>{children}</View>;
}

/** A head meta: a muted label and, in ink with tabular figures, its value ("Price as of Oct 8, 2026"). */
export interface SectionMeta {
  label: string;
  value: string;
}

/**
 * A section: the 20/600 title (a chevron when it opens a tab), a 13px muted meta on the title's
 * line, the 14px description 8 under it, then its content 16 under the head. `fund` is
 * TradingView's ETF head: 24/600/32, the description 16/24, 24 to the content.
 */
export function FinSection({
  title,
  sub,
  meta,
  onTitlePress,
  variant = 'stock',
  testID,
  children,
}: {
  title?: string;
  sub?: string;
  meta?: SectionMeta | null;
  onTitlePress?: () => void;
  variant?: 'stock' | 'fund';
  testID?: string;
  children: ReactNode;
}): React.JSX.Element {
  const isFund = variant === 'fund';
  const titleText = (
    <Text
      style={[styles.title, isFund ? finType.fundSectionTitle : finType.sectionTitle]}
      accessibilityRole="header"
    >
      {title}
    </Text>
  );
  return (
    <View testID={testID} style={styles.section}>
      {title ? (
        <View style={[styles.head, isFund && styles.fundHead]}>
          <View style={styles.titleRow}>
            {onTitlePress ? (
              <Pressable
                accessibilityRole="link"
                onPress={onTitlePress}
                hitSlop={10}
                style={styles.titleLink}
              >
                {titleText}
                <FinancialsGlyph name="chev" size={20} />
              </Pressable>
            ) : (
              titleText
            )}
            {meta ? (
              <Text style={styles.meta}>
                {meta.label} <Text style={styles.metaValue}>{meta.value}</Text>
              </Text>
            ) : null}
          </View>
          {sub ? (
            <Text style={[styles.sub, isFund ? styles.fundSub : finType.sub]}>{sub}</Text>
          ) : null}
        </View>
      ) : null}
      {children}
    </View>
  );
}

/**
 * A card: the 16/600 title with the meta and the control (CardToggle or PeriodSegment) on its
 * first line, then the content 8 under it. Beside a 28px toggle the title drops 2 and the meta 5;
 * beside the 34px segment the title drops 5.
 */
export function FinCard({
  title,
  meta,
  control,
  controlKind,
  testID,
  children,
}: {
  title: string;
  meta?: string | null;
  control?: ReactNode;
  controlKind?: 'toggle' | 'segment';
  testID?: string;
  children: ReactNode;
}): React.JSX.Element {
  const titleTop = controlKind === 'toggle' ? 2 : controlKind === 'segment' ? 5 : 0;
  const metaTop = controlKind === 'toggle' ? 5 : 3;
  return (
    <View testID={testID}>
      <View style={styles.cardHead}>
        <Text style={[styles.cardTitle, { marginTop: titleTop }]} accessibilityRole="header">
          {title}
        </Text>
        {meta ? <Text style={[styles.meta, { marginTop: metaTop }]}>{meta}</Text> : null}
        {control}
      </View>
      {children}
    </View>
  );
}

/** Cards in a section, 32 apart. */
export function FinCards({ children }: { children: ReactNode }): React.JSX.Element {
  return <View style={styles.cards}>{children}</View>;
}

const styles = StyleSheet.create({
  body: {
    paddingTop: finLayout.firstSectionTop,
    paddingBottom: finLayout.bodyBottom,
    gap: finLayout.sectionGap,
  },
  section: { paddingHorizontal: layout.inset },
  head: { marginBottom: finLayout.sectionHeadBottom },
  fundHead: { marginBottom: finLayout.fundSectionHeadBottom },
  titleRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    columnGap: 8,
  },
  titleLink: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  title: { color: FIN_COLORS.ink, fontWeight: '600' },
  meta: { marginLeft: 'auto', color: FIN_COLORS.inkMuted, ...finType.meta },
  metaValue: { color: FIN_COLORS.ink, fontVariant: ['tabular-nums'] },
  sub: { marginTop: finLayout.subTop, color: FIN_COLORS.ink },
  fundSub: { marginBottom: finLayout.fundSubBottom, ...finType.fundSub },
  cards: { gap: finLayout.cardGap },
  cardHead: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginBottom: finLayout.cardHeadBottom,
  },
  cardTitle: { flex: 1, minWidth: 0, color: FIN_COLORS.ink, fontWeight: '600', ...finType.cardTitle },
});
