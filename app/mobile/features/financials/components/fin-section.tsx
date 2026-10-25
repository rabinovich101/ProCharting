import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { layout } from '../../../theme/tokens';
import { FIN_COLORS } from '../lib/financials-colors';
import { finLayout, finType } from '../lib/financials-layout';
import { FinancialsGlyph } from './financials-glyph';
import { UnavailableLine } from './financials-state';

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
 * A no-break space glues a card title's last word to its help glyph and is the 4 between them
 * (the system font's space at 16/600 is about 4; 3.94 on Expo web). A browser may break before an
 * inline box that follows a word joiner, never after a no-break space; text matching reads it as
 * white space.
 */
const GLYPH_GLUE = '\u00A0';

/**
 * A card title, 16/600. With `hasHelp`, the 18px ink-faint help glyph rides 4 after the last
 * word, its foot 3 under the baseline (`P` `.pc-native-fin-h3 svg`); the word and the glyph never
 * part, so a title that wraps ends in the glyph. The glyph sits in a 15-tall inline box whose
 * foot is the baseline, so it never grows the 24px line.
 */
function CardTitle({
  title,
  hasHelp,
  top,
}: {
  title: string;
  hasHelp: boolean;
  top: number;
}): React.JSX.Element {
  if (!hasHelp) {
    return (
      <Text style={[styles.cardTitle, { marginTop: top }]} accessibilityRole="header">
        {title}
      </Text>
    );
  }
  const lastWordStart = title.lastIndexOf(' ') + 1;
  return (
    <Text
      style={[styles.cardTitle, { marginTop: top }]}
      accessibilityRole="header"
      accessibilityLabel={title}
    >
      {title.slice(0, lastWordStart)}
      <Text>
        {title.slice(lastWordStart)}
        {GLYPH_GLUE}
        <View style={styles.helpBox}>
          <View style={styles.helpGlyph}>
            <FinancialsGlyph
              name="help"
              size={finLayout.cardHelpGlyph}
              color={FIN_COLORS.inkFaint}
            />
          </View>
        </View>
      </Text>
    </Text>
  );
}

/**
 * A card: the 16/600 title (its help glyph unless `hasHelp` is false), the meta (a muted label
 * and its ink value) and the control (CardToggle or PeriodSegment) on its first line, then the
 * content `headBottom` (8) under it. Beside a 28px toggle the title drops 2 and the meta 5;
 * beside the 34px segment the title drops 5. An unavailable card keeps the title, drops the meta
 * and the control, and shows its message 8 under the head in place of the content.
 */
export function FinCard({
  title,
  hasHelp = true,
  meta,
  control,
  controlKind,
  headBottom = finLayout.cardHeadBottom,
  unavailableMessage,
  testID,
  children,
}: {
  title: string;
  hasHelp?: boolean;
  meta?: SectionMeta | null;
  control?: ReactNode;
  controlKind?: 'toggle' | 'segment';
  headBottom?: number;
  unavailableMessage?: string | null;
  testID?: string;
  children?: ReactNode;
}): React.JSX.Element {
  const isUnavailable = unavailableMessage != null;
  const shownKind = isUnavailable || control == null ? undefined : controlKind;
  const titleTop = shownKind === 'toggle' ? 2 : shownKind === 'segment' ? 5 : 0;
  const metaTop = shownKind === 'toggle' ? 5 : 3;
  return (
    <View testID={testID}>
      <View
        style={[
          styles.cardHead,
          { marginBottom: isUnavailable ? finLayout.cardHeadBottom : headBottom },
        ]}
      >
        <CardTitle title={title} hasHelp={hasHelp} top={titleTop} />
        {meta && !isUnavailable ? (
          <Text style={[styles.meta, { marginTop: metaTop }]}>
            {meta.label ? `${meta.label} ` : null}
            <Text style={styles.metaValue}>{meta.value}</Text>
          </Text>
        ) : null}
        {isUnavailable ? null : control}
      </View>
      {isUnavailable ? <UnavailableLine text={unavailableMessage} /> : children}
    </View>
  );
}

/** Cards in a section, 32 apart (Earnings: 40). */
export function FinCards({
  gap = finLayout.cardGap,
  children,
}: {
  gap?: number;
  children: ReactNode;
}): React.JSX.Element {
  return <View style={{ gap }}>{children}</View>;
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
  cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  cardTitle: { flex: 1, minWidth: 0, color: FIN_COLORS.ink, fontWeight: '600', ...finType.cardTitle },
  helpBox: {
    width: finLayout.cardHelpGlyph,
    height: finLayout.cardHelpGlyph - finLayout.inlineGlyphDrop,
  },
  helpGlyph: { position: 'absolute', top: 0, left: 0 },
});
