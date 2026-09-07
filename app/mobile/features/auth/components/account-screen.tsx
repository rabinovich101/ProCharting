import { useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../../../components/icon';
import { colors, layout } from '../../../theme/tokens';
import { getAuthApiOrigin } from '../lib/auth-config';
import type { MobileAuthController } from '../types/auth';
import { AccountButton, AccountField, AccountIcon } from './account-controls';
import { accountStyles as styles } from './account-styles';

type AccountView = 'chooser' | 'login' | 'signup' | 'recover' | 'confirmation';
const titles: Record<AccountView, string> = {
  chooser: 'Welcome to ProCharting',
  login: 'Log in',
  signup: 'Create your account',
  recover: 'Reset your password',
  confirmation: 'Check your email',
};

export function AccountScreen({
  auth,
  onClose,
}: {
  auth: MobileAuthController;
  onClose: () => void;
}): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const [view, setView] = useState<AccountView>('chooser');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [confirmation, setConfirmation] = useState<'signup' | 'recover'>('signup');
  const [helpError, setHelpError] = useState<string | null>(null);
  const [activeProvider, setActiveProvider] = useState<'google' | 'github' | null>(null);
  const formVisible = !auth.user && auth.ready && ['login', 'signup', 'recover'].includes(view);
  const footerVisible = !auth.user && auth.ready && ['chooser', 'login', 'signup'].includes(view);
  const title = auth.user ? 'Account' : titles[view];

  function handleViewChange(next: AccountView): void {
    if (auth.busy) return;
    Keyboard.dismiss();
    auth.clearFeedback();
    setHelpError(null);
    setPassword('');
    setView(next);
  }

  function handleBackPress(): void {
    if (auth.busy) return;
    if (auth.user || view === 'chooser' || !auth.ready) {
      Keyboard.dismiss();
      onClose();
    } else handleViewChange(view === 'recover' || view === 'confirmation' ? 'login' : 'chooser');
  }

  async function handleFormSubmit(): Promise<void> {
    if (auth.busy || !auth.ready) return;
    Keyboard.dismiss();
    if (view === 'login') {
      if (await auth.login(email, password)) {
        setPassword('');
        setView('chooser');
      }
    } else if (view === 'signup') {
      if (await auth.signup(email, password, displayName)) {
        setPassword('');
        setConfirmation('signup');
        setView('confirmation');
      }
    } else if (view === 'recover' && (await auth.recover(email))) {
      setConfirmation('recover');
      setView('confirmation');
    }
  }

  async function handleProviderLogin(provider: 'google' | 'github'): Promise<void> {
    if (auth.busy || !auth.ready) return;
    setActiveProvider(provider);
    try {
      await auth.loginWithProvider(provider);
    } finally {
      setActiveProvider(null);
    }
  }

  async function handleHelpPress(): Promise<void> {
    try {
      setHelpError(null);
      await Linking.openURL(`${getAuthApiOrigin()}/docs`);
    } catch {
      setHelpError('Unable to open Help center. Please try again.');
    }
  }

  return (
    <KeyboardAvoidingView
      testID="account-screen"
      accessibilityViewIsModal
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      style={[
        styles.screen,
        {
          paddingTop: Math.max(insets.top, 12),
          paddingLeft: insets.left,
          paddingRight: insets.right,
        },
      ]}
    >
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          accessibilityState={{ disabled: auth.busy }}
          disabled={auth.busy}
          onPress={handleBackPress}
          style={({ pressed }) => [
            styles.back,
            pressed && styles.pressed,
            auth.busy && styles.disabled,
          ]}
        >
          <AccountIcon name="back" />
          <Text style={styles.backText}>Back</Text>
        </Pressable>
      </View>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        bounces={false}
      >
        <View style={styles.welcome}>
          <Icon name="brand" size={layout.touch} />
          <Text accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
        </View>
        {!auth.ready ? (
          <View style={styles.loading}>
            {!auth.error ? (
              <>
                <ActivityIndicator color={colors.icon} />
                <Text style={styles.copy} accessibilityLiveRegion="polite">
                  Loading your account…
                </Text>
              </>
            ) : (
              <AccountButton
                label="Try again"
                onPress={auth.retryInitialization}
                disabled={auth.busy}
                busy={auth.busy}
              />
            )}
          </View>
        ) : auth.user ? (
          <View style={styles.stack}>
            <View style={styles.identity}>
              <View style={styles.avatar}>
                <Text style={styles.avatarText}>
                  {(auth.user.displayName || auth.user.email || 'P').charAt(0).toUpperCase()}
                </Text>
              </View>
              <View style={styles.identityCopy}>
                <Text style={styles.identityName}>
                  {auth.user.displayName || auth.user.email || 'ProCharting account'}
                </Text>
                {auth.user.email ? <Text style={styles.copy}>{auth.user.email}</Text> : null}
              </View>
            </View>
            <AccountButton
              label="Help center"
              icon="help"
              row
              disabled={auth.busy}
              onPress={() => void handleHelpPress()}
            />
            <AccountButton
              label={auth.busy ? 'Logging out…' : 'Log out'}
              icon="logout"
              row
              disabled={auth.busy}
              busy={auth.busy}
              onPress={() => void auth.logout()}
            />
          </View>
        ) : view === 'chooser' ? (
          <View>
            <View style={styles.stack}>
              <AccountButton
                label="Continue with Google"
                icon="google"
                onPress={() => void handleProviderLogin('google')}
                disabled={auth.busy}
                busy={auth.busy && activeProvider === 'google'}
              />
              <AccountButton
                label="Continue with GitHub"
                icon="github"
                onPress={() => void handleProviderLogin('github')}
                disabled={auth.busy}
                busy={auth.busy && activeProvider === 'github'}
              />
            </View>
            <View style={styles.divider}>
              <View style={styles.dividerLine} />
              <Text style={styles.copy}>or sign in with</Text>
              <View style={styles.dividerLine} />
            </View>
            <AccountButton
              label="Email"
              icon="email"
              onPress={() => handleViewChange('login')}
              disabled={auth.busy}
            />
          </View>
        ) : view === 'confirmation' ? (
          <View style={styles.stack}>
            <Text style={styles.copy}>
              {confirmation === 'signup'
                ? 'Follow the confirmation link in your email, then return here to log in.'
                : 'Open the reset link in your email to choose a new password, then return here to log in.'}
            </Text>
            <AccountButton
              label="Back to log in"
              primary
              disabled={auth.busy}
              onPress={() => handleViewChange('login')}
            />
          </View>
        ) : null}
        {formVisible ? (
          <View style={styles.stack}>
            {view === 'recover' ? (
              <Text style={styles.copy}>
                Enter your email and we'll send you a password reset link.
              </Text>
            ) : null}
            {view === 'signup' ? (
              <AccountField
                label="Name (optional)"
                placeholder="Your name"
                autoComplete="name"
                textContentType="name"
                value={displayName}
                onChangeText={setDisplayName}
                editable={!auth.busy}
                autoCapitalize="words"
              />
            ) : null}
            <AccountField
              label="Email"
              placeholder="you@example.com"
              value={email}
              onChangeText={setEmail}
              editable={!auth.busy}
              keyboardType="email-address"
              autoCapitalize="none"
              autoComplete="email"
              textContentType="username"
              returnKeyType={view === 'recover' ? 'send' : 'next'}
              onSubmitEditing={view === 'recover' ? (): void => void handleFormSubmit() : undefined}
            />
            {view !== 'recover' ? (
              <AccountField
                label="Password"
                placeholder={view === 'signup' ? 'Create a password' : 'Password'}
                password
                value={password}
                onChangeText={setPassword}
                editable={!auth.busy}
                autoCapitalize="none"
                autoComplete={view === 'signup' ? 'new-password' : 'current-password'}
                textContentType={view === 'signup' ? 'newPassword' : 'password'}
                returnKeyType="go"
                onSubmitEditing={() => void handleFormSubmit()}
              />
            ) : null}
            {view === 'login' ? (
              <Pressable
                accessibilityRole="button"
                disabled={auth.busy}
                onPress={() => handleViewChange('recover')}
                style={[styles.link, auth.busy && styles.disabled]}
              >
                <Text style={styles.linkText}>Forgot password?</Text>
              </Pressable>
            ) : null}
            <AccountButton
              label={
                auth.busy
                  ? 'Please wait…'
                  : view === 'signup'
                    ? 'Create account'
                    : view === 'recover'
                      ? 'Send reset link'
                      : 'Log in'
              }
              primary
              busy={auth.busy}
              disabled={auth.busy}
              onPress={() => void handleFormSubmit()}
            />
          </View>
        ) : null}
        {auth.error || auth.notice || helpError ? (
          <View style={styles.feedback}>
            {auth.error || helpError ? (
              <Text
                accessibilityRole="alert"
                accessibilityLiveRegion="assertive"
                style={styles.error}
              >
                {auth.error || helpError}
              </Text>
            ) : null}
            {auth.notice ? (
              <Text accessibilityLiveRegion="polite" style={styles.copy}>
                {auth.notice}
              </Text>
            ) : null}
          </View>
        ) : null}
      </ScrollView>
      {footerVisible ? (
        <View
          style={[
            styles.footer,
            { minHeight: 64 + insets.bottom, paddingBottom: Math.max(insets.bottom, 8) },
          ]}
        >
          <Text style={styles.footerText}>
            {view === 'signup' ? 'Already have an account?' : "Don't have an account?"}
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={auth.busy}
            accessibilityState={{ disabled: auth.busy }}
            onPress={() => handleViewChange(view === 'signup' ? 'login' : 'signup')}
            style={[styles.link, auth.busy && styles.disabled]}
          >
            <Text style={styles.linkText}>{view === 'signup' ? 'Log in' : 'Sign up'}</Text>
          </Pressable>
        </View>
      ) : (
        <View style={{ height: insets.bottom }} />
      )}
    </KeyboardAvoidingView>
  );
}
