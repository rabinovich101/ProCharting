import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, layout, typography } from '../theme/tokens';
import { Icon } from './icon';
import type { SheetProps } from './ui-types';

export function Sheet({
  title,
  closeLabel,
  visible,
  onSheetClose,
  children,
  variant = 'sheet',
  header,
  scroll = true,
  testID,
}: SheetProps): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const full = variant === 'full';
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onSheetClose}
      statusBarTranslucent
    >
      <View style={styles.overlay}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onSheetClose} accessible={false} />
        <View
          testID={testID}
          accessibilityViewIsModal
          accessibilityLabel={header ? title : undefined}
          style={[
            styles.sheet,
            full && styles.full,
            {
              paddingTop: full ? Math.max(insets.top, 12) : 0,
              paddingBottom: Math.max(insets.bottom, layout.inset),
            },
          ]}
        >
          {full ? null : <View style={styles.handle} />}
          {header !== undefined ? (
            header
          ) : (
            <View style={styles.header}>
              <Text accessibilityRole="header" style={styles.title}>
                {title}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={closeLabel}
                onPress={onSheetClose}
                style={({ pressed }) => [styles.close, pressed && styles.pressed]}
              >
                <Icon name="close" />
              </Pressable>
            </View>
          )}
          {scroll ? (
            <ScrollView bounces={false} keyboardShouldPersistTaps="handled">
              {children}
            </ScrollView>
          ) : (
            <View style={styles.content}>{children}</View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: colors.scrim },
  sheet: {
    width: '100%',
    maxWidth: 600,
    alignSelf: 'center',
    maxHeight: '80%',
    backgroundColor: colors.background,
    borderTopLeftRadius: layout.sheetRadius,
    borderTopRightRadius: layout.sheetRadius,
    paddingHorizontal: layout.inset,
  },
  full: { flex: 1, maxHeight: '100%', maxWidth: undefined, borderTopLeftRadius: 0, borderTopRightRadius: 0 },
  content: { flex: 1, minHeight: 0 },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.divider,
    alignSelf: 'center',
    marginTop: 8,
  },
  header: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: { fontSize: typography.sheetTitle, fontWeight: '600', color: colors.foreground },
  close: {
    width: layout.touch,
    height: layout.touch,
    borderRadius: layout.chipRadius,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { backgroundColor: colors.selected },
});
