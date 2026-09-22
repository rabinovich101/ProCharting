import { Fragment, useRef, type ReactNode } from 'react';

export type MenuKey = 'timeframe' | 'chartStyle' | 'indicators';
export interface MenuOption<T extends string> {
  value: T;
  label: string;
  shortLabel?: string;
  description?: string;
  group?: string;
  /**
   * Account-only row for a signed-out visitor. Locked is not disabled — the row
   * stays clickable so the click can open the sign-in dialog.
   */
  locked?: boolean;
}

export const focusMenuItem = (menuKey: MenuKey, index: number) => {
  window.requestAnimationFrame(() => {
    const items = Array.from(
      document.querySelectorAll<HTMLButtonElement>(`[data-menu-key="${menuKey}"]`)
    );
    items[index]?.focus();
  });
};

/** Marks an account-only control for signed-out visitors. See DESIGN.md § Menus. */
export const LockGlyph = () => (
  <svg className="menu-lock" viewBox="0 0 12 12" aria-hidden="true">
    <path
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      d="M3.6 5.2V3.6a2.4 2.4 0 0 1 4.8 0v1.6M2.9 5.2h6.2v5H2.9z"
    />
  </svg>
);

export interface ToolbarDropdownProps<T extends string> {
  menuKey: MenuKey;
  label: string;
  options: Array<MenuOption<T>>;
  value: T;
  openMenu: MenuKey | null;
  setOpenMenu: (menu: MenuKey | null) => void;
  onChange: (value: T) => void;
  /** Called instead of onChange when a `locked` option is picked. */
  onLockedSelect?: (value: T) => void;
  /**
   * Why this option cannot be picked right now, or null when it can. Unlike `locked` the row is
   * inert: the reason depends on other chart state rather than on the account, so there is
   * nothing for a click to resolve. A prop rather than a field on the option because the option
   * list is static data that also allow-lists persisted values.
   */
  getUnavailableReason?: (value: T) => string | null;
  renderIcon?: (value: T) => ReactNode;
  align?: 'left' | 'right';
  className?: string;
}

export function ToolbarDropdown<T extends string>({
  menuKey,
  label,
  options,
  value,
  openMenu,
  setOpenMenu,
  onChange,
  onLockedSelect,
  getUnavailableReason,
  renderIcon,
  align = 'left',
  className = '',
}: ToolbarDropdownProps<T>) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const isOpen = openMenu === menuKey;
  const menuId = `${menuKey}-menu`;
  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));
  const selectedOption = options[selectedIndex] || options[0];

  const closeMenu = () => {
    setOpenMenu(null);
    triggerRef.current?.focus();
  };

  const selectOption = (nextValue: T) => {
    const option = options.find((candidate) => candidate.value === nextValue);
    if (getUnavailableReason?.(nextValue)) return;
    if (option?.locked) {
      onLockedSelect?.(nextValue);
      setOpenMenu(null);
      return;
    }

    onChange(nextValue);
    closeMenu();
  };

  const handleTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setOpenMenu(menuKey);
      focusMenuItem(menuKey, selectedIndex);
    }
  };

  const handleOptionKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    option: MenuOption<T>,
    index: number
  ) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusMenuItem(menuKey, (index + 1) % options.length);
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      focusMenuItem(menuKey, (index - 1 + options.length) % options.length);
      return;
    }

    if (event.key === 'Home') {
      event.preventDefault();
      focusMenuItem(menuKey, 0);
      return;
    }

    if (event.key === 'End') {
      event.preventDefault();
      focusMenuItem(menuKey, options.length - 1);
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu();
      return;
    }

    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      selectOption(option.value);
    }
  };

  return (
    <div className={`toolbar-dropdown align-${align} ${className}`} data-open={isOpen}>
      <button
        ref={triggerRef}
        type="button"
        className="toolbar-trigger"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={menuId}
        onClick={() => setOpenMenu(isOpen ? null : menuKey)}
        onKeyDown={handleTriggerKeyDown}
      >
        {renderIcon?.(selectedOption.value)}
        <span className="trigger-label">{selectedOption.shortLabel || selectedOption.label}</span>
        <span className="trigger-caret" aria-hidden="true" />
      </button>

      {isOpen && (
        <div className="toolbar-menu" id={menuId} role="menu" aria-label={label}>
          {options.map((option, index) => {
            const unavailableReason = getUnavailableReason?.(option.value) ?? null;
            return (
              <Fragment key={option.value}>
                {option.group && option.group !== options[index - 1]?.group && (
                  <div className="toolbar-menu-divider" role="separator" />
                )}
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={option.value === value}
                  aria-disabled={unavailableReason ? true : undefined}
                  title={unavailableReason ?? undefined}
                  className="toolbar-menu-item"
                  data-active={option.value === value}
                  data-locked={option.locked ? 'true' : undefined}
                  data-unavailable={unavailableReason ? 'true' : undefined}
                  data-menu-key={menuKey}
                  data-menu-value={option.value}
                  onClick={() => selectOption(option.value)}
                  onKeyDown={(event) => handleOptionKeyDown(event, option, index)}
                >
                  <span className="menu-check" aria-hidden="true" />
                  {renderIcon?.(option.value)}
                  <span className="menu-item-copy">
                    <strong>{option.label}</strong>
                    {(unavailableReason || option.description) && (
                      <small>{unavailableReason ?? option.description}</small>
                    )}
                  </span>
                  {option.locked && <LockGlyph />}
                </button>
              </Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}
