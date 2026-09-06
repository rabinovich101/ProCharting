import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, initialWindowMetrics } from 'react-native-safe-area-context';
import { WatchlistScreen } from '../features/watchlist/components/watchlist-screen';

export function App(): React.JSX.Element {
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <StatusBar style="dark" />
      <WatchlistScreen />
    </SafeAreaProvider>
  );
}
