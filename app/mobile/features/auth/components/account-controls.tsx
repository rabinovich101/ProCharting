import { useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { colors } from '../../../theme/tokens';
import { accountStyles as styles } from './account-styles';

type AccountIconName = 'back' | 'email' | 'help' | 'logout' | 'eye' | 'eye-off';
const paths: Record<AccountIconName, string> = {
  back: 'M15 5L8 12L15 19',
  email: 'M3 5H21V19H3ZM3 6L12 13L21 6',
  help: 'M21 12A9 9 0 1 1 3 12A9 9 0 1 1 21 12ZM9 9A3 3 0 1 1 13 11.83V14M12 17H12.01',
  logout: 'M10 4H4V20H10M14 8L18 12L14 16M8 12H21',
  eye: 'M2 12Q12 0 22 12Q12 24 2 12ZM15 12A3 3 0 1 1 9 12A3 3 0 1 1 15 12Z',
  'eye-off': 'M3 3L21 21M2 12Q6 7 9 7M15 7Q19 9 22 12Q19 16 16 17M11 18Q6 17 2 12',
};

export function AccountIcon({ name }: { name: AccountIconName }): React.JSX.Element {
  return (
    <Svg width={22} height={22} viewBox="0 0 24 24" aria-hidden>
      <Path
        d={paths[name]}
        fill="none"
        stroke={colors.icon}
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function AccountButton({
  label,
  onPress,
  disabled,
  busy,
  primary,
  row,
  icon,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  primary?: boolean;
  row?: boolean;
  icon?: AccountIconName;
}): React.JSX.Element {
  const [focused, setFocused] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled), busy: Boolean(busy) }}
      disabled={disabled}
      onPress={onPress}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={({ pressed }) => [
        styles.action,
        primary && styles.primary,
        row && styles.row,
        pressed && styles.pressed,
        focused && styles.focused,
        disabled && styles.disabled,
      ]}
    >
      {({ pressed }) => (
        <>
          {busy ? (
            <ActivityIndicator color={primary && !pressed ? colors.background : colors.icon} />
          ) : icon ? (
            <AccountIcon name={icon} />
          ) : null}
          <Text
            style={[
              styles.actionText,
              primary && styles.primaryText,
              pressed && styles.pressedText,
            ]}
          >
            {label}
          </Text>
        </>
      )}
    </Pressable>
  );
}

export function AccountField({
  label,
  password = false,
  ...props
}: TextInputProps & {
  label: string;
  password?: boolean;
}): React.JSX.Element {
  const [focused, setFocused] = useState(false);
  const [revealed, setRevealed] = useState(false);
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <View style={[styles.inputFrame, focused && styles.focused]}>
        <TextInput
          {...props}
          accessibilityLabel={label}
          autoCorrect={false}
          placeholderTextColor={colors.muted}
          selectionColor={colors.focus}
          secureTextEntry={password && !revealed}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          style={styles.input}
        />
        {password ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={revealed ? 'Hide password' : 'Show password'}
            disabled={props.editable === false}
            onPress={() => setRevealed((previous) => !previous)}
            style={styles.passwordToggle}
          >
            <AccountIcon name={revealed ? 'eye-off' : 'eye'} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
