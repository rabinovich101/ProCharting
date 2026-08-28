import { useRef, useState } from 'react';
import type { Dispatch, KeyboardEvent, SetStateAction } from 'react';

/**
 * One entry of `FEATURE_DIALOGS`. `ChartWorkspace` keeps the catalog — it resolves the entry
 * from `headerPanel` before rendering — so only the shape travels here.
 */
export interface FeatureDialogCopy {
  title: string;
  eyebrow: string;
  body: string;
}

const BROKER_TABS = [
  {
    id: 'featured',
    label: 'Featured',
    brokers: ['Paper Trading', 'Fusion Markets', 'Capital.com', 'TradeStation'],
  },
  {
    id: 'crypto',
    label: 'Crypto',
    brokers: ['OKX', 'Gate', 'Bybit', 'Binance'],
  },
  {
    id: 'futures',
    label: 'Futures',
    brokers: ['TradeStation'],
  },
] as const;

type BrokerTabId = (typeof BROKER_TABS)[number]['id'];

interface FeatureDialogProps {
  /** Non-null by construction: the call site keeps the `featureDialog &&` guard. */
  featureDialog: FeatureDialogCopy;
  closeHeaderOverlays: () => void;
}

interface BrokerDialogProps {
  selectedBroker: string;
  setSelectedBroker: Dispatch<SetStateAction<string>>;
  closeHeaderOverlays: () => void;
}

/**
 * The account-gate modal shown when a signed-out visitor reaches a feature that needs one.
 * Both actions close it; the copy comes from `FEATURE_DIALOGS`.
 */
export function FeatureDialog({ featureDialog, closeHeaderOverlays }: FeatureDialogProps) {
  return (
    <div className="header-modal-backdrop" onMouseDown={closeHeaderOverlays}>
      <div
        className="header-modal feature-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={featureDialog.eyebrow}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="header-modal-title">
          <strong>{featureDialog.eyebrow}</strong>
          <button type="button" aria-label="Close menu" onClick={closeHeaderOverlays}>
            ×
          </button>
        </div>
        <div className="feature-dialog-body">
          <strong>{featureDialog.title}</strong>
          <span>{featureDialog.body}</span>
          <div className="feature-dialog-actions">
            <button type="button" className="settings-ok" onClick={closeHeaderOverlays}>
              Join for free
            </button>
            <button type="button" onClick={closeHeaderOverlays}>
              Learn more
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * "Trade with your broker" — the broker picker behind the command bar's Trade button. The
 * catalog is browse-only until broker connections are available.
 */
export function BrokerDialog({
  selectedBroker,
  setSelectedBroker,
  closeHeaderOverlays,
}: BrokerDialogProps) {
  const [activeBrokerTab, setActiveBrokerTab] = useState<BrokerTabId>('featured');
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleBrokerTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, tabIndex: number) => {
    let nextTabIndex: number;

    switch (event.key) {
      case 'ArrowRight':
        nextTabIndex = (tabIndex + 1) % BROKER_TABS.length;
        break;
      case 'ArrowLeft':
        nextTabIndex = (tabIndex - 1 + BROKER_TABS.length) % BROKER_TABS.length;
        break;
      case 'Home':
        nextTabIndex = 0;
        break;
      case 'End':
        nextTabIndex = BROKER_TABS.length - 1;
        break;
      default:
        return;
    }

    event.preventDefault();
    const nextTab = BROKER_TABS[nextTabIndex];
    if (!nextTab) return;

    setActiveBrokerTab(nextTab.id);
    tabRefs.current[nextTabIndex]?.focus();
  };

  return (
    <div className="header-modal-backdrop" onMouseDown={closeHeaderOverlays}>
      <div
        className="header-modal broker-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Trade with your broker"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="header-modal-title">
          <strong>Trade with your broker</strong>
          <button type="button" aria-label="Close menu" onClick={closeHeaderOverlays}>
            ×
          </button>
        </div>
        <div className="broker-dialog-body">
          <div
            className="broker-tabs"
            role="tablist"
            aria-label="Broker categories"
            aria-orientation="horizontal"
          >
            {BROKER_TABS.map((tab, tabIndex) => {
              const isActive = activeBrokerTab === tab.id;

              return (
                <button
                  key={tab.id}
                  ref={(element) => {
                    tabRefs.current[tabIndex] = element;
                  }}
                  id={`broker-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-controls={`broker-panel-${tab.id}`}
                  aria-selected={isActive}
                  data-active={isActive}
                  tabIndex={isActive ? 0 : -1}
                  onClick={() => setActiveBrokerTab(tab.id)}
                  onKeyDown={(event) => handleBrokerTabKeyDown(event, tabIndex)}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
          {BROKER_TABS.map((tab) => (
            <div
              key={tab.id}
              id={`broker-panel-${tab.id}`}
              className="broker-grid"
              role="tabpanel"
              aria-labelledby={`broker-tab-${tab.id}`}
              hidden={activeBrokerTab !== tab.id}
            >
              {tab.brokers.map((broker) => (
                <button
                  key={broker}
                  type="button"
                  aria-pressed={selectedBroker === broker}
                  data-active={selectedBroker === broker}
                  onClick={() => setSelectedBroker(broker)}
                >
                  <strong>{broker}</strong>
                  <small>Browse only · Connections coming soon</small>
                </button>
              ))}
            </div>
          ))}
        </div>
        <div className="settings-footer">
          <span className="selected-broker-status" role="status" aria-live="polite">
            {selectedBroker} selected for browsing. Broker connections are coming soon; no
            credentials or orders are sent.
          </span>
          <button type="button" className="settings-ok" disabled>
            Connections coming soon
          </button>
        </div>
      </div>
    </div>
  );
}
