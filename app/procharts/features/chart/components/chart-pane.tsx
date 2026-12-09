import { useEffect, useRef } from 'react';
import type {
  CanvasHTMLAttributes,
  CSSProperties,
  MouseEvent,
  MouseEventHandler,
  PointerEvent,
  ReactNode,
  Ref,
  TouchEvent,
} from 'react';
import {
  createTwoFingerDoubleTapState,
  trackTwoFingerTapCancel,
  trackTwoFingerTapEnd,
  trackTwoFingerTapMove,
  trackTwoFingerTapStart,
} from '@/features/chart/lib/two-finger-double-tap';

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
  /** A two-finger double tap on any of the pane's chart canvases. */
  onTwoFingerDoubleTap?: () => void;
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
 * Record whether the pane was last driven by a mouse or by a finger or pen. After a touch,
 * globals.css lets only data-nav-controls show the controls, because the :hover and
 * :focus-within a tap leaves behind would hold them open. Keyed on the input rather than on
 * `(hover: none)`, so a touch laptop and an iPad with a trackpad each get the right rules.
 */
const setNavigationInput = (stack: HTMLDivElement, input: 'mouse' | 'touch') => {
  if (stack.dataset.navInput !== input) stack.dataset.navInput = input;
};

/** How long the navigation controls stay up after the last touch or pen pointer lifts. */
const NAVIGATION_CONTROLS_TOUCH_HIDE_DELAY_MS = 3000;
/** How long after the touch that revealed the controls its own click can still arrive. */
const NAVIGATION_CONTROLS_REVEALING_CLICK_MS = 600;
const NAVIGATION_CONTROL_SELECTOR = '.chart-navigation-controls, .chart-pane-controls';
const OTHER_CONTROL_SELECTOR =
  'button, a, input, select, textarea, [role="button"], [role="menuitem"]';

/**
 * Reveal the navigation controls while the mouse is inside their trigger band.
 *
 * The band is `.chart-navigation-controls-trigger`, which is `pointer-events: none` so it can
 * never intercept the canvas underneath it: the crosshair and the bottom pane's time-scale drag
 * both live in that same strip. Hit-testing its rect from a pointermove that bubbled up out of the
 * canvas keeps the reveal proximity identical to the old `:hover` rule without blocking anything.
 *
 * Mouse only. Touch and pen reveal the controls from ChartPane's pointerdown instead, and the
 * compatibility mouse events a tap fires after touchend are not pointer events, so they cannot
 * hide what the tap revealed.
 */
const updateNavigationControlsProximity = (event: PointerEvent<HTMLDivElement>) => {
  if (event.pointerType !== 'mouse') return;

  const stack = event.currentTarget;
  setNavigationInput(stack, 'mouse');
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

const isChartCanvas = (target: EventTarget) =>
  target instanceof Element && target.closest('.chart-canvas') !== null;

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
  onTwoFingerDoubleTap,
  className = '',
  style,
  stackStyle,
}: ChartPaneProps) {
  const canvasClassName = ['chart-canvas', canvasProps.className].filter(Boolean).join(' ');
  // The stack the touch or pen pointers in touchPointerIdsRef went down on.
  const touchStackRef = useRef<HTMLDivElement | null>(null);
  const touchPointerIdsRef = useRef(new Set<number>());
  const navigationControlsHideTimerRef = useRef<number | null>(null);
  // When the last primary touch went down off the controls and revealed them; null once a pointer
  // went down on them or a mouse went down.
  const revealingTouchDownAtRef = useRef<number | null>(null);
  const twoFingerDoubleTapRef = useRef(createTwoFingerDoubleTapState());

  const clearNavigationControlsHideTimer = () => {
    if (navigationControlsHideTimerRef.current === null) return;
    window.clearTimeout(navigationControlsHideTimerRef.current);
    navigationControlsHideTimerRef.current = null;
  };

  // Lifts are watched on the window, in the capture phase: WebKit sends a touch pointerup to
  // whatever is under the finger when it lifts, which can be outside this pane, and a child that
  // stops the event must not leave the controls up with no hide scheduled.
  useEffect(() => {
    const handlePointerRelease = (event: globalThis.PointerEvent) => {
      if (event.pointerType === 'mouse') return;

      const pointerIds = touchPointerIdsRef.current;
      const stack = touchStackRef.current;
      if (!pointerIds.delete(event.pointerId) || pointerIds.size > 0 || !stack) return;

      if (navigationControlsHideTimerRef.current !== null) {
        window.clearTimeout(navigationControlsHideTimerRef.current);
      }
      navigationControlsHideTimerRef.current = window.setTimeout(() => {
        navigationControlsHideTimerRef.current = null;
        setNavigationControlsVisible(stack, false);
      }, NAVIGATION_CONTROLS_TOUCH_HIDE_DELAY_MS);
    };

    window.addEventListener('pointerup', handlePointerRelease, true);
    window.addEventListener('pointercancel', handlePointerRelease, true);
    return () => {
      window.removeEventListener('pointerup', handlePointerRelease, true);
      window.removeEventListener('pointercancel', handlePointerRelease, true);
      if (navigationControlsHideTimerRef.current !== null) {
        window.clearTimeout(navigationControlsHideTimerRef.current);
        navigationControlsHideTimerRef.current = null;
      }
    };
  }, []);

  // Capture phase, so a child that stops the pointerdown (the pane resize handle does) cannot
  // skip the reveal.
  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const stack = event.currentTarget;
    const target = event.target instanceof Element ? event.target : null;
    if (event.isPrimary) {
      // Hidden controls are pointer-events: none, so a pointer that went down on them proves they
      // were up, whatever showed them: the touch timer, the mouse band or keyboard focus.
      const isOnControls = target?.closest('.chart-navigation-controls') != null;
      revealingTouchDownAtRef.current =
        event.pointerType !== 'mouse' && !isOnControls ? performance.now() : null;
    }
    setNavigationInput(stack, event.pointerType === 'mouse' ? 'mouse' : 'touch');
    if (event.pointerType === 'mouse') {
      // The canvas ends its drag on `mouseleave`, so a pan or an anchor drag used to stop at
      // the first legend it crossed. Captured, the canvas keeps the mouse until release.
      if (event.button === 0 && target?.matches('canvas.chart-canvas')) {
        target.setPointerCapture(event.pointerId);
      }
      return;
    }
    // A tap on another control in the pane (the price-scale menu, a legend action) does not
    // reveal the bar: iOS Safari drops the click of a tap that makes content appear.
    if (
      target?.closest(OTHER_CONTROL_SELECTOR) &&
      !target.closest(NAVIGATION_CONTROL_SELECTOR)
    ) {
      return;
    }

    if (event.isPrimary) {
      // No other touch is down, so any id still here lost its pointerup and must not pin the bar.
      touchPointerIdsRef.current.clear();
    }
    touchStackRef.current = stack;
    touchPointerIdsRef.current.add(event.pointerId);
    clearNavigationControlsHideTimer();
    setNavigationControlsVisible(stack, true);
  };

  // iOS Safari hit-tests the click that follows a tap at the tap point after touchend, so the
  // tap that reveals the controls would also press the button that just appeared under it.
  // That click is dropped; any later one, or a keyboard click (detail 0), passes.
  const handleNavigationControlsClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    const revealedAt = revealingTouchDownAtRef.current;
    if (event.detail === 0 || revealedAt === null) return;
    if (performance.now() - revealedAt > NAVIGATION_CONTROLS_REVEALING_CLICK_MS) return;
    if (!(event.target instanceof Element)) return;
    if (!event.target.closest('.chart-navigation-controls')) return;

    event.preventDefault();
    event.stopPropagation();
  };

  // Bubble phase, after the canvas's own touch handlers have finished with the event.
  const handleTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    const touches = Array.from(event.changedTouches);
    twoFingerDoubleTapRef.current = trackTwoFingerTapStart(
      twoFingerDoubleTapRef.current,
      touches,
      event.timeStamp,
      touches.every((touch) => isChartCanvas(touch.target)),
      event.touches.length === touches.length,
    );
  };

  const handleTouchMove = (event: TouchEvent<HTMLDivElement>) => {
    twoFingerDoubleTapRef.current = trackTwoFingerTapMove(
      twoFingerDoubleTapRef.current,
      Array.from(event.changedTouches),
    );
  };

  const handleTouchEnd = (event: TouchEvent<HTMLDivElement>) => {
    const result = trackTwoFingerTapEnd(
      twoFingerDoubleTapRef.current,
      Array.from(event.changedTouches),
      event.timeStamp,
    );
    twoFingerDoubleTapRef.current = result.state;
    if (result.isDoubleTap) onTwoFingerDoubleTap?.();
  };

  const handleTouchCancel = (event: TouchEvent<HTMLDivElement>) => {
    twoFingerDoubleTapRef.current = trackTwoFingerTapCancel(
      twoFingerDoubleTapRef.current,
      Array.from(event.changedTouches),
    );
  };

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
        onPointerDownCapture={handlePointerDown}
        onPointerMove={updateNavigationControlsProximity}
        onPointerLeave={(event) => {
          if (event.pointerType !== 'mouse') return;
          setNavigationControlsVisible(event.currentTarget, false);
        }}
        onClickCapture={handleNavigationControlsClickCapture}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchCancel}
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
