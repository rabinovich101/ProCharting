import type {
  CanvasHTMLAttributes,
  CSSProperties,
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
