import type { CanvasHTMLAttributes, CSSProperties, ReactNode, Ref } from 'react';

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
  navigationControls?: ReactNode;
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
  navigationControls,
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
      <div className="chart-pane-stack" ref={stackRef} style={stackStyle}>
        <div className="chart-pane-row chart-price-pane-row">
          <canvas {...canvasProps} ref={canvasRef} className={canvasClassName} />
          {children}
        </div>
        {indicatorPanes}
        {navigationControls}
      </div>
    </div>
  );
}
