'use client';

import {
  type ComponentType,
  type KeyboardEvent as ReactKeyboardEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  AlarmClockPlus,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  FilePlus2,
  RotateCcw,
  Settings,
} from 'lucide-react';

import { useDismissLayer } from '@/lib/useDismissLayer';

const MENU_WIDTH = 292;
const MENU_ESTIMATED_HEIGHT = 536;
const SUBMENU_WIDTH = 96;
const VIEWPORT_GUTTER = 8;

export interface ChartContextMenuState {
  paneIndex: number;
  x: number;
  y: number;
  symbolLabel: string;
  price: number;
  priceLabel: string;
  lastPrice: number;
  drawingCount: number;
  indicatorCount: number;
}

interface ChartContextMenuProps {
  menu: ChartContextMenuState | null;
  onClose: () => void;
  onResetView: (paneIndex: number) => void;
  onCopyPrice: (priceLabel: string) => void | Promise<void>;
  onCreateAlert: (paneIndex: number, price: number) => void;
  onOpenTrading: (paneIndex: number) => void;
  onOpenTableView: (paneIndex: number) => void;
  onOpenObjectTree: (paneIndex: number) => void;
  onSaveTemplate: (paneIndex: number) => void;
  onRemoveDrawings: (paneIndex: number) => void;
  onRemoveIndicators: (paneIndex: number) => void;
  onOpenSettings: (paneIndex: number) => void;
}

interface MenuItemProps {
  label: string;
  icon?: ComponentType<{ 'aria-hidden'?: boolean; size?: number; strokeWidth?: number }>;
  shortcut?: string;
  disabled?: boolean;
  disabledReason?: string;
  submenu?: boolean;
  submenuExpanded?: boolean;
  onClick?: () => void;
  onPointerEnter?: () => void;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
  buttonRef?: (node: HTMLButtonElement | null) => void;
}

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.min(Math.max(value, minimum), Math.max(minimum, maximum));

const getMenuButtons = (menu: HTMLElement | null) =>
  menu
    ? Array.from(
        menu.querySelectorAll<HTMLButtonElement>(
          'button[data-chart-context-menu-item="true"]:not(:disabled)',
        ),
      )
    : [];

function MenuItem({
  label,
  icon: Icon,
  shortcut,
  disabled = false,
  disabledReason,
  submenu = false,
  submenuExpanded = false,
  onClick,
  onPointerEnter,
  onKeyDown,
  buttonRef,
}: MenuItemProps) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className="chart-context-menu-item"
      data-chart-context-menu-item="true"
      role="menuitem"
      aria-haspopup={submenu ? 'menu' : undefined}
      aria-expanded={submenu ? submenuExpanded : undefined}
      disabled={disabled}
      title={disabled ? disabledReason : undefined}
      onClick={onClick}
      onPointerEnter={onPointerEnter}
      onKeyDown={onKeyDown}
    >
      <span className="chart-context-menu-icon" aria-hidden="true">
        {Icon ? <Icon aria-hidden={true} size={18} strokeWidth={1.8} /> : null}
      </span>
      <span className="chart-context-menu-label">{label}</span>
      <span className="chart-context-menu-shortcut" aria-hidden="true">
        {submenu ? <ChevronRight size={16} strokeWidth={1.8} /> : shortcut}
      </span>
    </button>
  );
}

const Separator = () => <div className="chart-context-menu-separator" role="separator" />;

/**
 * TradingView-style context menu for the main price canvas. The trigger is deliberately
 * owned by `ChartStage`'s price-canvas props; oscillator canvases never mount it.
 */
export function ChartContextMenu({
  menu,
  onClose,
  onResetView,
  onCopyPrice,
  onCreateAlert,
  onOpenTrading,
  onOpenTableView,
  onOpenObjectTree,
  onSaveTemplate,
  onRemoveDrawings,
  onRemoveIndicators,
  onOpenSettings,
}: ChartContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const templateTriggerRef = useRef<HTMLButtonElement | null>(null);
  const templateItemRef = useRef<HTMLButtonElement | null>(null);
  const [templatePlacement, setTemplatePlacement] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const [keyboardNavigation, setKeyboardNavigation] = useState(false);

  useDismissLayer({
    active: menu !== null,
    priority: 'popup',
    onOutsidePointer: (event) => {
      if (
        !(event.target instanceof Element) ||
        !event.target.closest('[data-chart-context-menu="true"]')
      ) {
        setTemplatePlacement(null);
        onClose();
      }
    },
    onEscape: (event) => {
      event.preventDefault();
      setTemplatePlacement(null);
      onClose();
    },
  });

  useLayoutEffect(() => {
    if (!menu) return;

    setTemplatePlacement(null);
    setKeyboardNavigation(false);
    const frame = window.requestAnimationFrame(() => {
      getMenuButtons(menuRef.current)[0]?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [menu]);

  if (!menu) return null;

  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const left = clamp(menu.x, VIEWPORT_GUTTER, viewportWidth - MENU_WIDTH - VIEWPORT_GUTTER);
  const top = clamp(
    menu.y,
    VIEWPORT_GUTTER,
    viewportHeight - Math.min(MENU_ESTIMATED_HEIGHT, viewportHeight - VIEWPORT_GUTTER * 2) -
      VIEWPORT_GUTTER,
  );
  const maxHeight = Math.max(220, viewportHeight - top - VIEWPORT_GUTTER);
  const sellOrderType = menu.price >= menu.lastPrice ? 'limit' : 'stop';
  const buyOrderType = menu.price >= menu.lastPrice ? 'stop' : 'limit';
  const drawingLabel = `Remove ${menu.drawingCount} drawing${menu.drawingCount === 1 ? '' : 's'}`;
  const indicatorLabel = `Remove ${menu.indicatorCount} indicator${
    menu.indicatorCount === 1 ? '' : 's'
  }`;

  const closeThen = (action: () => void | Promise<void>) => () => {
    setTemplatePlacement(null);
    onClose();
    void action();
  };

  const closeTemplate = () => setTemplatePlacement(null);
  const openTemplate = (focusSubmenu = false) => {
    const triggerRect = templateTriggerRef.current?.getBoundingClientRect();
    if (!triggerRect) return;

    const preferredLeft = triggerRect.right - 1;
    const submenuLeft =
      preferredLeft + SUBMENU_WIDTH <= viewportWidth - VIEWPORT_GUTTER
        ? preferredLeft
        : triggerRect.left - SUBMENU_WIDTH + 1;
    setTemplatePlacement({
      left: clamp(
        submenuLeft,
        VIEWPORT_GUTTER,
        viewportWidth - SUBMENU_WIDTH - VIEWPORT_GUTTER,
      ),
      top: clamp(triggerRect.top, VIEWPORT_GUTTER, viewportHeight - 44 - VIEWPORT_GUTTER),
    });

    if (focusSubmenu) {
      window.requestAnimationFrame(() => templateItemRef.current?.focus());
    }
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    // Escape belongs to the dismiss stack. Every other key stays in the menu, so the chart's
    // hotkeys (E arms a drawing tool, Delete removes the selected drawing, Ctrl/Cmd+Z undoes)
    // cannot fire from it.
    if (event.key === 'Escape') return;
    event.stopPropagation();
    if (event.key === 'Tab') {
      setTemplatePlacement(null);
      onClose();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;

    setKeyboardNavigation(true);
    const buttons = getMenuButtons(menuRef.current);
    if (buttons.length === 0) return;
    const currentIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let nextIndex = currentIndex;

    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = buttons.length - 1;
    if (event.key === 'ArrowDown') nextIndex = (Math.max(currentIndex, -1) + 1) % buttons.length;
    if (event.key === 'ArrowUp') {
      nextIndex = currentIndex <= 0 ? buttons.length - 1 : currentIndex - 1;
    }

    event.preventDefault();
    closeTemplate();
    buttons[nextIndex]?.focus();
  };

  const menuPortal = createPortal(
    <div
      ref={menuRef}
      className="chart-context-menu"
      data-chart-context-menu="true"
      data-keyboard-navigation={keyboardNavigation ? 'true' : undefined}
      role="menu"
      aria-label={`Chart actions for ${menu.symbolLabel}`}
      style={{ left, top, maxHeight }}
      onKeyDown={handleMenuKeyDown}
      onPointerMove={() => {
        if (keyboardNavigation) setKeyboardNavigation(false);
      }}
    >
      <MenuItem
        label="Reset chart view"
        icon={RotateCcw}
        shortcut="⌥ R"
        onClick={closeThen(() => onResetView(menu.paneIndex))}
        onPointerEnter={closeTemplate}
      />
      <Separator />
      <MenuItem
        label={`Copy price ${menu.priceLabel}`}
        onClick={closeThen(() => onCopyPrice(menu.priceLabel))}
        onPointerEnter={closeTemplate}
      />
      <MenuItem
        label="Paste"
        shortcut="⌘ V"
        disabled
        disabledReason="Paste is available after copying a supported chart object."
        onPointerEnter={closeTemplate}
      />
      <Separator />
      <MenuItem
        label={`Add alert on ${menu.symbolLabel} at ${menu.priceLabel}...`}
        icon={AlarmClockPlus}
        shortcut="⌥ A"
        onClick={closeThen(() => onCreateAlert(menu.paneIndex, menu.price))}
        onPointerEnter={closeTemplate}
      />
      <MenuItem
        label={`Sell 1 ${menu.symbolLabel} @ ${menu.priceLabel} ${sellOrderType}`}
        icon={ChevronDown}
        shortcut="⌥ ⇧ S"
        onClick={closeThen(() => onOpenTrading(menu.paneIndex))}
        onPointerEnter={closeTemplate}
      />
      <MenuItem
        label={`Buy 1 ${menu.symbolLabel} @ ${menu.priceLabel} ${buyOrderType}`}
        icon={ChevronUp}
        onClick={closeThen(() => onOpenTrading(menu.paneIndex))}
        onPointerEnter={closeTemplate}
      />
      <MenuItem
        label={`Add order on ${menu.symbolLabel} at ${menu.priceLabel}...`}
        icon={FilePlus2}
        shortcut="⇧ T"
        onClick={closeThen(() => onOpenTrading(menu.paneIndex))}
        onPointerEnter={closeTemplate}
      />
      <Separator />
      <MenuItem
        label="Lock vertical cursor line by time"
        disabled
        disabledReason="Locked cursor lines are not available yet."
        onPointerEnter={closeTemplate}
      />
      <Separator />
      <MenuItem
        label="Table view"
        onClick={closeThen(() => onOpenTableView(menu.paneIndex))}
        onPointerEnter={closeTemplate}
      />
      <MenuItem
        label="Object tree"
        onClick={closeThen(() => onOpenObjectTree(menu.paneIndex))}
        onPointerEnter={closeTemplate}
      />
      <MenuItem
        label="Chart template"
        submenu
        submenuExpanded={templatePlacement !== null}
        buttonRef={(node) => {
          templateTriggerRef.current = node;
        }}
        onClick={() => openTemplate(true)}
        onPointerEnter={() => openTemplate(false)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowRight') return;
          event.preventDefault();
          openTemplate(true);
        }}
      />
      <Separator />
      <MenuItem
        label={drawingLabel}
        disabled={menu.drawingCount === 0}
        disabledReason="There are no drawings on this price chart."
        onClick={closeThen(() => onRemoveDrawings(menu.paneIndex))}
        onPointerEnter={closeTemplate}
      />
      <MenuItem
        label={indicatorLabel}
        disabled={menu.indicatorCount === 0}
        disabledReason="There are no indicators on this chart."
        onClick={closeThen(() => onRemoveIndicators(menu.paneIndex))}
        onPointerEnter={closeTemplate}
      />
      <Separator />
      <MenuItem
        label="Settings..."
        icon={Settings}
        onClick={closeThen(() => onOpenSettings(menu.paneIndex))}
        onPointerEnter={closeTemplate}
      />
    </div>,
    document.querySelector('.chart-terminal') ?? document.body,
  );

  return (
    <>
      {menuPortal}
      {templatePlacement
        ? createPortal(
            <div
              className="chart-context-menu chart-context-menu-submenu"
              data-chart-context-menu="true"
              data-keyboard-navigation={keyboardNavigation ? 'true' : undefined}
              role="menu"
              aria-label="Chart template actions"
              style={templatePlacement}
              onPointerMove={() => {
                if (keyboardNavigation) setKeyboardNavigation(false);
              }}
              onKeyDown={(event) => {
                // A sibling portal, not a child of the menu, so its keys never reach
                // handleMenuKeyDown: the same rule again.
                if (event.key === 'Escape') return;
                event.stopPropagation();
                if (event.key === 'Tab') {
                  setTemplatePlacement(null);
                  onClose();
                  return;
                }
                if (event.key !== 'ArrowLeft') return;
                event.preventDefault();
                closeTemplate();
                templateTriggerRef.current?.focus();
              }}
            >
              <MenuItem
                label="Save as..."
                buttonRef={(node) => {
                  templateItemRef.current = node;
                }}
                onClick={closeThen(() => onSaveTemplate(menu.paneIndex))}
              />
            </div>,
            document.querySelector('.chart-terminal') ?? document.body,
          )
        : null}
    </>
  );
}
