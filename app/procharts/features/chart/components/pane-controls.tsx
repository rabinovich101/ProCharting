import { useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface PaneControlsProps {
  canMoveUp: boolean;
  canMoveDown: boolean;
  canDelete?: boolean;
  collapsed?: boolean;
  maximized?: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDelete?: () => void;
  onToggleCollapse?: () => void;
  onToggleMaximize: () => void;
}

interface PaneControlButtonProps {
  action: string;
  label: string;
  shortcutKey?: string;
  shortcut?: string;
  onClick: () => void;
  children: ReactNode;
}

const PaneControlButton = ({
  action,
  label,
  shortcutKey,
  shortcut,
  onClick,
  children,
}: PaneControlButtonProps) => {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const tooltipId = useId();
  const [tooltipPosition, setTooltipPosition] = useState<{ left: number; top: number } | null>(
    null
  );

  const showTooltip = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    setTooltipPosition({ left: rect.left + rect.width / 2, top: rect.top - 6 });
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        data-pane-control={action}
        aria-label={label}
        aria-describedby={tooltipPosition ? tooltipId : undefined}
        title={tooltipPosition ? undefined : label}
        onClick={onClick}
        onFocus={showTooltip}
        onBlur={() => setTooltipPosition(null)}
        onPointerEnter={showTooltip}
        onPointerLeave={() => setTooltipPosition(null)}
      >
        {children}
      </button>
      {tooltipPosition &&
        createPortal(
          <div
            id={tooltipId}
            className="chart-pane-control-tooltip"
            role="tooltip"
            style={tooltipPosition}
          >
            <span>{label}</span>
            {shortcut && (
              <span className="chart-pane-control-tooltip-shortcut">
                {shortcutKey && <kbd>{shortcutKey}</kbd>}
                <span>{shortcut}</span>
              </span>
            )}
          </div>,
          document.body
        )}
    </>
  );
};

const MoveUpIcon = () => (
  <svg viewBox="0 0 15 15" width="15" height="15" aria-hidden="true">
    <path fill="currentColor" d="M11.83 6.12l-.66.76L8 4.1V12H7V4.1L3.83 6.88l-.66-.76L7.5 2.34l4.33 3.78z" />
  </svg>
);

const MoveDownIcon = () => (
  <svg viewBox="0 0 15 15" width="15" height="15" aria-hidden="true">
    <path fill="currentColor" d="M11.83 8.88l-.66-.76L8 10.9V3H7v7.9L3.83 8.12l-.66.76 4.33 3.78 4.33-3.78z" />
  </svg>
);

const DeleteIcon = () => (
  <svg viewBox="0 0 15 15" width="15" height="15" aria-hidden="true">
    <path
      fill="currentColor"
      d="M6.5 2a.5.5 0 0 0-.5.5V3h3v-.5a.5.5 0 0 0-.5-.5h-2ZM10 3h3v1h-1.05l-.86 8.65A1.5 1.5 0 0 1 9.59 14H5.4a1.5 1.5 0 0 1-1.49-1.35L3.05 4H2V3h3v-.5C5 1.67 5.67 1 6.5 1h2c.83 0 1.5.67 1.5 1.5V3ZM4.05 4l.86 8.55a.5.5 0 0 0 .5.45H9.6a.5.5 0 0 0 .5-.45L10.94 4h-6.9Z"
    />
  </svg>
);

const CollapseIcon = () => (
  <svg viewBox="0 0 15 15" width="15" height="15" fill="none" aria-hidden="true">
    <path stroke="currentColor" d="M11 2 7.5 5 4 2" />
    <path stroke="currentColor" d="M4 13l3.5-3 3.5 3" />
  </svg>
);

const ExpandIcon = () => (
  <svg viewBox="0 0 15 15" width="15" height="15" fill="none" aria-hidden="true">
    <path stroke="currentColor" d="m4 5 3.5-3L11 5" />
    <path stroke="currentColor" d="M11 10l-3.5 3L4 10" />
  </svg>
);

const MaximizeIcon = () => (
  <svg viewBox="0 0 15 15" width="15" height="15" fill="none" aria-hidden="true">
    <path
      fill="currentColor"
      d="M4.5 12A1.5 1.5 0 0 1 3 10.5V9H2v1.5A2.5 2.5 0 0 0 4.5 13h6a2.5 2.5 0 0 0 2.5-2.5V9h-1v1.5c0 .83-.67 1.5-1.5 1.5h-6z"
    />
    <path
      fill="currentColor"
      d="M4.5 3C3.67 3 3 3.67 3 4.5V6H2V4.5A2.5 2.5 0 0 1 4.5 2h6A2.5 2.5 0 0 1 13 4.5V6h-1V4.5c0-.83-.67-1.5-1.5-1.5h-6z"
    />
  </svg>
);

export function PaneControls({
  canMoveUp,
  canMoveDown,
  canDelete = false,
  collapsed = false,
  maximized = false,
  onMoveUp,
  onMoveDown,
  onDelete,
  onToggleCollapse,
  onToggleMaximize,
}: PaneControlsProps) {
  return (
    <div
      className="chart-pane-controls"
      role="toolbar"
      aria-label="Pane controls"
      data-maximized={maximized ? 'true' : undefined}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      {canMoveUp && (
        <PaneControlButton action="move-up" label="Move pane up" onClick={onMoveUp}>
          <MoveUpIcon />
        </PaneControlButton>
      )}
      {canMoveDown && (
        <PaneControlButton action="move-down" label="Move pane down" onClick={onMoveDown}>
          <MoveDownIcon />
        </PaneControlButton>
      )}
      {canDelete && onDelete && (
        <PaneControlButton action="delete" label="Delete pane" onClick={onDelete}>
          <DeleteIcon />
        </PaneControlButton>
      )}
      {onToggleCollapse && (
        <PaneControlButton
          action={collapsed ? 'restore' : 'collapse'}
          label={collapsed ? 'Restore pane' : 'Collapse pane'}
          shortcutKey={collapsed ? undefined : '⌘'}
          shortcut={collapsed ? undefined : '+ Double click'}
          onClick={onToggleCollapse}
        >
          {collapsed ? <ExpandIcon /> : <CollapseIcon />}
        </PaneControlButton>
      )}
      {!collapsed && (
        <PaneControlButton
          action={maximized ? 'restore' : 'maximize'}
          label={maximized ? 'Restore pane' : 'Maximize pane'}
          shortcut={maximized ? undefined : 'Double click'}
          onClick={onToggleMaximize}
        >
          <MaximizeIcon />
        </PaneControlButton>
      )}
    </div>
  );
}
