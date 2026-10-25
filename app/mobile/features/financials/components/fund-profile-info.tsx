import { useEffect, useState } from 'react';
import * as Clipboard from 'expo-clipboard';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { FundDocumentState } from '../../../../procharts/features/financials/lib/fund/fund-document.ts';
import type { FundInfoRow } from '../../../../procharts/features/financials/lib/fund/fund-info.ts';
import type { TradingViewFundDocument } from '../../../../../packages/scanner-core/src/financials/document.ts';
import { layout } from '../../../theme/tokens';
import { FIN_COLORS } from '../lib/financials-colors';
import { finLayout, finType } from '../lib/financials-layout';
import { buildFundInfoRows } from '../lib/financials-view-models';
import { openExternalLink } from '../lib/open-external-link';
import { CompanyAbout } from './company-about';
import { FinSection } from './fin-section';
import { FinancialsGlyph } from './financials-glyph';
import { UnavailableLine } from './financials-state';
import { FUND_DATA_UNAVAILABLE, FundSectionSpinner } from './fund-profile-states';
import { KeyFactList, type KeyFactItem } from './key-fact-list';

const TITLE = 'Fund info';
/** How long the copy glyph shows its check (the website's). */
const COPY_DONE_MS = 1_500;
const GLYPH = 18;

/**
 * Copies the value with expo-clipboard; the glyph turns to a check in the up tone for 1.5 s, as on
 * the website. A 44 box around the 18px
 * glyph, its overhang taken back (`.pc-native-fin-fund-copy`); pressed, the glyph takes the ink.
 */
function CopyButton({ value, name }: { value: string; name: string }): React.JSX.Element {
  const [isDone, setIsDone] = useState(false);

  useEffect(() => {
    if (!isDone) return undefined;
    const timer = setTimeout(() => setIsDone(false), COPY_DONE_MS);
    return (): void => clearTimeout(timer);
  }, [isDone]);

  // A refused clipboard (the web's permission) leaves the glyph as it is, as on the website: the
  // value stays on screen.
  const handleCopyPress = (): void => {
    Clipboard.setStringAsync(value).then(
      (isCopied) => setIsDone(isCopied),
      () => undefined,
    );
  };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={isDone ? `${name} copied` : `Copy ${name}`}
      onPress={handleCopyPress}
      style={styles.copy}
    >
      {({ pressed }) => (
        <FinancialsGlyph
          name={isDone ? 'check' : 'copy'}
          size={GLYPH}
          color={isDone ? FIN_COLORS.up : pressed ? FIN_COLORS.ink : FIN_COLORS.inkSoft}
        />
      )}
    </Pressable>
  );
}

type IdentifiersRow = Extract<FundInfoRow, { kind: 'identifiers' }>;

/**
 * ISIN with its copy button and "+2 more", which opens CUSIP and FIGI under it, each with its own
 * copy button. The website opens them in a popover; here they push the rows below down.
 */
function IdentifiersValue({ row }: { row: IdentifiersRow }): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <View>
      <View style={styles.parts}>
        <Text style={styles.value}>{`${row.primary.name} ${row.primary.value}`}</Text>
        <CopyButton value={row.primary.value} name={row.primary.name} />
        {row.more.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: isOpen }}
            aria-expanded={isOpen}
            accessibilityLabel={`${row.more.length} more identifiers`}
            onPress={() => setIsOpen((open) => !open)}
            style={styles.tag}
          >
            {({ pressed }) => (
              <View style={[styles.tagChip, pressed && styles.tagChipPressed]}>
                <Text style={styles.tagText}>{`+${row.more.length} more`}</Text>
              </View>
            )}
          </Pressable>
        ) : null}
      </View>
      {isOpen
        ? row.more.map((identifier) => (
            <View key={identifier.name} style={[styles.parts, styles.moreIdentifier]}>
              <Text style={styles.value}>{`${identifier.name} ${identifier.value}`}</Text>
              <CopyButton value={identifier.value} name={identifier.name} />
            </View>
          ))
        : null}
    </View>
  );
}

/** One Fund info value: the issuer's logo letter, the home page link, the identifiers, the CFI code. */
function FundInfoValue({ row }: { row: FundInfoRow }): React.JSX.Element {
  switch (row.kind) {
    case 'link':
      return (
        <Pressable
          accessibilityRole="link"
          onPress={() => openExternalLink(row.href)}
          style={styles.link}
        >
          {({ pressed }) => (
            <>
              <Text style={[styles.value, pressed && styles.linkPressed]}>{row.host}</Text>
              <FinancialsGlyph name="external" size={GLYPH} color={FIN_COLORS.inkMuted} />
            </>
          )}
        </Pressable>
      );
    case 'identifiers':
      return <IdentifiersValue row={row} />;
    case 'copy':
      return (
        <View style={styles.parts}>
          <Text
            style={[styles.value, styles.dotted]}
            accessibilityLabel={`${row.value}, Classification of Financial Instruments code`}
          >
            {row.value}
          </Text>
          <CopyButton value={row.value} name={row.label} />
        </View>
      );
    case 'text':
      // The issuer carries its logo letter, as on TradingView; there is no issuer page to open.
      return row.id === 'issuer' ? (
        <View style={styles.parts}>
          <View
            style={styles.issuerLogo}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <Text style={styles.issuerLetter}>{row.value.trim().charAt(0).toUpperCase()}</Text>
          </View>
          <Text style={styles.value}>{row.value}</Text>
        </View>
      ) : (
        <Text style={styles.value}>{row.value}</Text>
      );
    default: {
      const unhandled: never = row;
      return unhandled;
    }
  }
}

/**
 * Fund info (TradingView's ETF pairs, `.pc-native-fin-facts.is-fund`): the rows the socket sends in
 * TradingView's order, then the description 24 under them at 18/28 with Show more. Loading keeps
 * the title over a spinner; an unavailable fund document keeps it over the website's line.
 */
export function FundInfoSection({
  fund,
}: {
  fund: FundDocumentState<TradingViewFundDocument>;
}): React.JSX.Element {
  if (fund.status !== 'ready') {
    return (
      <FinSection testID="fund-info" title={TITLE} variant="fund">
        {fund.status === 'loading' ? (
          <FundSectionSpinner label={TITLE} />
        ) : (
          <UnavailableLine text={FUND_DATA_UNAVAILABLE} />
        )}
      </FinSection>
    );
  }
  const { document } = fund;
  const about = document.profile.about;
  const items: KeyFactItem[] = buildFundInfoRows(document).map((row) => ({
    key: row.id,
    label: row.label,
    value: <FundInfoValue row={row} />,
  }));
  return (
    <FinSection testID="fund-info" title={TITLE} variant="fund">
      <KeyFactList items={items} variant="fund" />
      {about === null ? null : <CompanyAbout key={document.ticker} text={about} variant="fund" />}
    </FinSection>
  );
}

const styles = StyleSheet.create({
  value: {
    flexShrink: 1,
    color: FIN_COLORS.ink,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    ...finType.fundFact,
  },
  parts: { flexDirection: 'row', alignItems: 'center', gap: finLayout.fundPartGap },
  moreIdentifier: { marginTop: finLayout.fundFactBottom },
  copy: {
    width: layout.touch,
    height: layout.touch,
    marginHorizontal: -finLayout.fundCopyOverhangX,
    marginVertical: -finLayout.fundControlOverhangY,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tag: {
    height: layout.touch,
    marginVertical: -finLayout.fundControlOverhangY,
    justifyContent: 'center',
  },
  tagChip: {
    paddingHorizontal: finLayout.fundTagPaddingX,
    borderRadius: finLayout.fundTagRadius,
    backgroundColor: FIN_COLORS.fill,
  },
  tagChipPressed: { backgroundColor: FIN_COLORS.fillHover },
  tagText: { color: FIN_COLORS.ink, ...finType.fundTag },
  link: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 4,
    minHeight: layout.touch,
    marginVertical: -finLayout.fundControlOverhangY,
  },
  linkPressed: { textDecorationLine: 'underline' },
  dotted: {
    textDecorationLine: 'underline',
    textDecorationStyle: 'dotted',
    textDecorationColor: FIN_COLORS.inkMuted,
  },
  issuerLogo: {
    width: finLayout.fundLogoSmall,
    height: finLayout.fundLogoSmall,
    borderRadius: finLayout.fundLogoSmall / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: FIN_COLORS.fill,
  },
  issuerLetter: { color: FIN_COLORS.inkMuted, fontWeight: '600', ...finType.fundLogoSmall },
});
