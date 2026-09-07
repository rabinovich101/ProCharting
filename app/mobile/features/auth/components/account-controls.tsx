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

type AccountIconName =
  | 'back'
  | 'email'
  | 'help'
  | 'logout'
  | 'eye'
  | 'eye-off'
  | 'google'
  | 'github';
const paths: Record<Exclude<AccountIconName, 'google' | 'github'>, string> = {
  back: 'M15 5L8 12L15 19',
  email: 'M3 5H21V19H3ZM3 6L12 13L21 6',
  help: 'M21 12A9 9 0 1 1 3 12A9 9 0 1 1 21 12ZM9 9A3 3 0 1 1 13 11.83V14M12 17H12.01',
  logout: 'M10 4H4V20H10M14 8L18 12L14 16M8 12H21',
  eye: 'M2 12Q12 0 22 12Q12 24 2 12ZM15 12A3 3 0 1 1 9 12A3 3 0 1 1 15 12Z',
  'eye-off': 'M3 3L21 21M2 12Q6 7 9 7M15 7Q19 9 22 12Q19 16 16 17M11 18Q6 17 2 12',
};

// Exact provider artwork from app/procharts/public/auth; Google retains its brand colors.
const googlePaths = [
  {
    d: 'M117.6,61.3636364 C117.6,57.1090909 117.218182,53.0181818 116.509091,49.0909091 L60,49.0909091 L60,72.3 L92.2909091,72.3 C90.9,79.8 86.6727273,86.1545455 80.3181818,90.4090909 L80.3181818,105.463636 L99.7090909,105.463636 C111.054545,95.0181818 117.6,79.6363636 117.6,61.3636364 L117.6,61.3636364 Z',
    fill: '#4285F4',
  },
  {
    d: 'M60,120 C76.2,120 89.7818182,114.627273 99.7090909,105.463636 L80.3181818,90.4090909 C74.9454545,94.0090909 68.0727273,96.1363636 60,96.1363636 C44.3727273,96.1363636 31.1454545,85.5818182 26.4272727,71.4 L6.38181818,71.4 L6.38181818,86.9454545 C16.2545455,106.554545 36.5454545,120 60,120 L60,120 Z',
    fill: '#34A853',
  },
  {
    d: 'M26.4272727,71.4 C25.2272727,67.8 24.5454545,63.9545455 24.5454545,60 C24.5454545,56.0454545 25.2272727,52.2 26.4272727,48.6 L26.4272727,33.0545455 L6.38181818,33.0545455 C2.31818182,41.1545455 0,50.3181818 0,60 C0,69.6818182 2.31818182,78.8454545 6.38181818,86.9454545 L26.4272727,71.4 L26.4272727,71.4 Z',
    fill: '#FBBC05',
  },
  {
    d: 'M60,23.8636364 C68.8090909,23.8636364 76.7181818,26.8909091 82.9363636,32.8363636 L100.145455,15.6272727 C89.7545455,5.94545455 76.1727273,0 60,0 C36.5454545,0 16.2545455,13.4454545 6.38181818,33.0545455 L26.4272727,48.6 C31.1454545,34.4181818 44.3727273,23.8636364 60,23.8636364 L60,23.8636364 Z',
    fill: '#EA4335',
  },
] as const;
const githubPath =
  'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12';

export function AccountIcon({ name }: { name: AccountIconName }): React.JSX.Element {
  if (name === 'google') {
    return (
      <Svg width={22} height={22} viewBox="0 0 118 120" aria-hidden>
        {googlePaths.map(({ d, fill }) => (
          <Path key={fill} d={d} fill={fill} />
        ))}
      </Svg>
    );
  }
  if (name === 'github') {
    return (
      <Svg width={22} height={22} viewBox="0 0 24 24" aria-hidden>
        <Path d={githubPath} fill={colors.icon} />
      </Svg>
    );
  }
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
