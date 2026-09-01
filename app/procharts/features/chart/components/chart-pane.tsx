import type {
  CanvasHTMLAttributes,
  CSSProperties,
  MouseEvent,
  MouseEventHandler,
  ReactNode,
  Ref,
} from 'react';

interface ChartPaneCell {
  column: string;
  row: string;
}

export interface ChartPaneProps {
  cell: ChartPaneCell;
  paneIndex: number;
  active: boolean;
  onActivate: () => void;
  canvasRef: Ref<HTMLCanvasElement>;
  canvasProps: CanvasHTMLAttributes<HTMLCanvasElement> & Record<`data-${string}`, string | number | boolean | undefined>;
  stackRef?: Ref<HTMLDivElement>;
  children: ReactNode;
  indicatorPanes?: ReactNode;
  paneControls?: ReactNode;
  navigationControls?: ReactNode;
  priceRowOrder?: number;
  priceRowMaximized?: boolean;
  priceOwnsTimeScale?: boolean;
  hasMaximizedRow?: boolean;
  onPriceRowDoubleClick?: MouseEventHandler<HTMLDivElement>;
  className?: string;
  style?: CSSProperties;
  stackStyle?: CSSProperties;
}

const setNavigationControlsVisible = (stack: HTMLDivElement, visible: boolean) => {
  const next = visible ? 'visible' : undefined;
  if (stack.dataset.navControls === next) return;

  if (next) {
    stack.dataset.navControls = next;
  } else {
    delete stack.dataset.navControls;
  }
};

/**
 * Reveal the navigation controls while the pointer is inside their trigger band.
 *
 * The band is `.chart-navigation-controls-trigger`, which is `pointer-events: none` so it can
 * never intercept the canvas underneath it: the crosshair and the bottom pane's time-scale drag
 * both live in that same strip. Hit-testing its rect from a mousemove that bubbled up out of the
 * canvas keeps the reveal proximity identical to the old `:hover` rule without blocking anything.
 */
const updateNavigationControlsProximity = (event: MouseEvent<HTMLDivElement>) => {
  const stack = event.currentTarget;
  const trigger = stack.querySelector<HTMLElement>(':scope > .chart-navigation-controls-trigger');
  if (!trigger) return;

  const bounds = trigger.getBoundingClientRect();
  const inside =
    event.clientX >= bounds.left &&
    event.clientX <= bounds.right &&
    event.clientY >= bounds.top &&
    event.clientY <= bounds.bottom;

  setNavigationControlsVisible(stack, inside);
};

export function ChartPane({
  cell,
  paneIndex,
  active,
  onActivate,
  canvasRef,
  canvasProps,
  stackRef,
  children,
  indicatorPanes,
  paneControls,
  navigationControls,
  priceRowOrder,
  priceRowMaximized = false,
  priceOwnsTimeScale = false,
  hasMaximizedRow = false,
  onPriceRowDoubleClick,
  className = '',
  style,
  stackStyle,
}: ChartPaneProps) {
  const canvasClassName = ['chart-canvas', canvasProps.className].filter(Boolean).join(' ');

  return (
    <div
      className={['chart-layout-cell', className].filter(Boolean).join(' ')}
      data-active={active}
      data-pane-index={paneIndex + 1}
      aria-current={active ? 'true' : undefined}
      onFocus={onActivate}
      onPointerDownCapture={onActivate}
      style={{
        ...style,
        gridColumn: cell.column,
        gridRow: cell.row,
      }}
    >
      <div
        className="chart-pane-stack"
        ref={stackRef}
        style={stackStyle}
        data-has-maximized={hasMaximizedRow ? 'true' : undefined}
        onMouseMove={updateNavigationControlsProximity}
        onMouseLeave={(event) => setNavigationControlsVisible(event.currentTarget, false)}
      >
        <div
          className="chart-pane-row chart-price-pane-row"
          data-pane-row="price"
          data-maximized={priceRowMaximized ? 'true' : undefined}
          data-time-scale-owner={priceOwnsTimeScale ? 'true' : undefined}
          data-hidden-by-maximize={
            hasMaximizedRow && !priceRowMaximized ? 'true' : undefined
          }
          style={{ order: priceRowOrder }}
          onDoubleClick={onPriceRowDoubleClick}
        >
          <canvas {...canvasProps} ref={canvasRef} className={canvasClassName} />
          {children}
          {paneControls}
        </div>
        {indicatorPanes}
        {navigationControls}
      </div>
    </div>
  );
}
