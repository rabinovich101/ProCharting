import { StatusBar } from 'expo-status-bar';
import { useState } from 'react';
import { Modal } from 'react-native';
import { SafeAreaProvider, initialWindowMetrics } from 'react-native-safe-area-context';
import { MobileRuntimeTelemetry } from '../components/runtime-telemetry';
import { AccountScreen } from '../features/auth/components/account-screen';
import { useMobileAuth } from '../features/auth/lib/use-mobile-auth';
import { WatchlistScreen } from '../features/watchlist/components/watchlist-screen';

export function App(): React.JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false);
  const auth = useMobileAuth();
  function closeMenu(): void {
    if (!auth.busy) setMenuOpen(false);
  }
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <StatusBar style="dark" />
      <MobileRuntimeTelemetry key={`telemetry:${auth.user?.id ?? 'guest'}`} />
      <WatchlistScreen
        key={auth.user?.id ?? (auth.ready ? 'guest' : 'connecting')}
        userId={auth.user?.id ?? null}
        authReady={auth.ready}
        onMenuPress={() => setMenuOpen(true)}
      />
      <Modal
        visible={menuOpen}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={closeMenu}
      >
        {menuOpen ? <AccountScreen auth={auth} onClose={closeMenu} /> : null}
      </Modal>
    </SafeAreaProvider>
  );
}
