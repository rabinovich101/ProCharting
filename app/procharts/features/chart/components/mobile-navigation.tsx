import { ChartNoAxesCombined, Compass, List, Menu, Users } from 'lucide-react';

export type MobileDestination = 'watchlist' | 'chart' | 'explore' | 'community' | 'menu';

const DESTINATIONS = [
  { id: 'watchlist', label: 'Watchlist', icon: List },
  { id: 'chart', label: 'Chart', icon: ChartNoAxesCombined },
  { id: 'explore', label: 'Explore', icon: Compass },
  { id: 'community', label: 'Community', icon: Users },
  { id: 'menu', label: 'Menu', icon: Menu },
] as const;

export function MobileNavigation({
  activeDestination,
  onNavigate,
}: {
  activeDestination: MobileDestination;
  onNavigate: (destination: MobileDestination, trigger: HTMLButtonElement) => void;
}) {
  return (
    <nav className="mobile-navigation" aria-label="Main navigation">
      {DESTINATIONS.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          className="account-nav-item"
          aria-current={activeDestination === id ? 'page' : undefined}
          aria-haspopup={id === 'menu' ? 'dialog' : undefined}
          onClick={(event) => onNavigate(id, event.currentTarget)}
        >
          <Icon size={22} strokeWidth={1.8} aria-hidden="true" />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}
