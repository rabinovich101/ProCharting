import type { Dispatch, SetStateAction } from 'react';

/**
 * One entry of `FEATURE_DIALOGS`. `ChartWorkspace` keeps the catalog — it resolves the entry
 * from `headerPanel` before rendering — so only the shape travels here.
 */
export interface FeatureDialogCopy {
  title: string;
  eyebrow: string;
  body: string;
}

const BROKER_OPTIONS = [
  'Paper Trading',
  'Fusion Markets',
  'OKX',
  'Gate',
  'Bybit',
  'Binance',
  'Capital.com',
  'TradeStation',
];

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
 * category tabs are static markup, as they were inline.
 */
export function BrokerDialog({
  selectedBroker,
  setSelectedBroker,
  closeHeaderOverlays,
}: BrokerDialogProps) {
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
          <div className="broker-tabs" role="tablist" aria-label="Broker categories">
            <button type="button" role="tab" aria-selected="true" data-active="true">
              Featured
            </button>
            <button type="button" role="tab" aria-selected="false">
              Crypto
            </button>
            <button type="button" role="tab" aria-selected="false">
              Futures
            </button>
          </div>
          <div className="broker-grid" role="list" aria-label="Featured brokers">
            {BROKER_OPTIONS.map((broker) => (
              <button
                key={broker}
                type="button"
                role="listitem"
                data-active={selectedBroker === broker}
                onClick={() => setSelectedBroker(broker)}
              >
                <strong>{broker}</strong>
                <small>{broker === 'Paper Trading' ? 'Simulated account' : 'Broker connection'}</small>
              </button>
            ))}
          </div>
        </div>
        <div className="settings-footer">
          <span className="selected-broker-status">{selectedBroker}</span>
          <button type="button" className="settings-ok" onClick={closeHeaderOverlays}>
            Connect
          </button>
        </div>
      </div>
    </div>
  );
}
