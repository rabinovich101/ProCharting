'use client';

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';

import { clamp } from '@/features/chart/lib/math';
import { useDismissLayer } from '@/lib/useDismissLayer';

interface TimezoneMenuPlacement {
  left: number;
  top: number;
  maxHeight: number;
}

/**
 * Open/close, placement and keyboard handling for the chart clock's time-zone picker.
 *
 * The pane rows clip (`overflow: hidden`), so the menu is portalled and positioned in
 * viewport coordinates — the same reason `usePriceScaleSettingsMenuController` does it, and
 * the same geometry rules: prefer opening upward from a control docked at the bottom of the
 * chart, fall back to downward when there is more room there, and never let the list run
 * under the top bar.
 *
 * Simpler than the price-scale controller in two ways: there is one menu (no submenu) and
 * one trigger (the clock is not per-pane), so nothing here is keyed by pane index.
 */
export const useChartTimezoneMenuController = () => {
  const [timezoneMenuOpen, setTimezoneMenuOpen] = useState(false);
  const [timezoneMenuPlacement, setTimezoneMenuPlacement] = useState<TimezoneMenuPlacement | null>(
    null,
  );
  const timezoneTriggerRef = useRef<HTMLButtonElement | null>(null);
  const timezoneMenuRef = useRef<HTMLDivElement | null>(null);

  const closeTimezoneMenu = (restoreFocus = true) => {
    setTimezoneMenuOpen(false);
    setTimezoneMenuPlacement(null);
    if (restoreFocus) {
      window.requestAnimationFrame(() => timezoneTriggerRef.current?.focus());
    }
  };
  const openTimezoneMenu = () => {
    setTimezoneMenuPlacement(null);
    setTimezoneMenuOpen(true);
  };

  const handleTimezoneMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') {
      // Let focus leave, then drop the layer — trapping Tab in a 99-row list is worse than
      // closing it.
      window.requestAnimationFrame(() => closeTimezoneMenu(false));
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeTimezoneMenu();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;

    event.preventDefault();
    const items = Array.from(
      timezoneMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [],
    );
    if (items.length === 0) return;

    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    const nextIndex =
      event.key === 'ArrowUp'
        ? currentIndex <= 0
          ? items.length - 1
          : currentIndex - 1
        : currentIndex < 0 || currentIndex === items.length - 1
          ? 0
          : currentIndex + 1;
    items[nextIndex]?.focus();
  };

  useDismissLayer({
    active: timezoneMenuOpen,
    priority: 'popup',
    onOutsidePointer: (event) => {
      if (
        !(event.target instanceof Element) ||
        !event.target.closest('[data-chart-timezone], [data-chart-timezone-overlay]')
      ) {
        closeTimezoneMenu(false);
      }
    },
    onEscape: (event) => {
      event.preventDefault();
      closeTimezoneMenu();
    },
  });

  // Land the caret on the current zone, so opening the menu and pressing Enter is a no-op
  // and ArrowUp/Down walks away from where the user already is rather than from the top of
  // a 99-row list.
  useEffect(() => {
    if (!timezoneMenuOpen || !timezoneMenuPlacement) return;

    const focusFrame = window.requestAnimationFrame(() => {
      const selected = timezoneMenuRef.current?.querySelector<HTMLButtonElement>(
        '[role="menuitemradio"][aria-checked="true"]',
      );
      selected?.focus();
      selected?.scrollIntoView({ block: 'center' });
    });
    return () => window.cancelAnimationFrame(focusFrame);
  }, [timezoneMenuOpen, timezoneMenuPlacement]);

  useEffect(() => {
    if (!timezoneMenuOpen) return;

    const positionMenu = () => {
      const trigger = timezoneTriggerRef.current;
      const menu = timezoneMenuRef.current;
      if (!trigger || !menu) return;

      const viewportMargin = 8;
      const menuGap = 6;
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      const viewportTop = Math.max(
        viewportMargin,
        (document.querySelector<HTMLElement>('.chart-topbar')?.getBoundingClientRect().bottom ?? 0) +
          viewportMargin,
      );
      const triggerBounds = trigger.getBoundingClientRect();
      const menuWidth = Math.min(menu.offsetWidth || 260, viewportWidth - viewportMargin * 2);
      const naturalHeight = Math.min(
        menu.scrollHeight || menu.offsetHeight || 420,
        Math.max(1, viewportHeight - viewportTop - viewportMargin),
      );
      const roomAbove = Math.max(0, triggerBounds.top - menuGap - viewportTop);
      const roomBelow = Math.max(0, viewportHeight - triggerBounds.bottom - menuGap - viewportMargin);
      const openAbove = roomAbove >= Math.min(160, naturalHeight) || roomAbove >= roomBelow;
      const maxHeight = Math.max(1, openAbove ? roomAbove : roomBelow);
      const renderedHeight = Math.min(naturalHeight, maxHeight);
      const left = clamp(
        triggerBounds.right - menuWidth,
        viewportMargin,
        Math.max(viewportMargin, viewportWidth - viewportMargin - menuWidth),
      );
      const top = clamp(
        openAbove ? triggerBounds.top - menuGap - renderedHeight : triggerBounds.bottom + menuGap,
        viewportTop,
        Math.max(viewportTop, viewportHeight - viewportMargin - renderedHeight),
      );

      setTimezoneMenuPlacement((current) =>
        current && current.left === left && current.top === top && current.maxHeight === maxHeight
          ? current
          : { left, top, maxHeight },
      );
    };

    positionMenu();
    const frame = window.requestAnimationFrame(positionMenu);
    window.addEventListener('resize', positionMenu);
    window.addEventListener('scroll', positionMenu, true);

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', positionMenu);
      window.removeEventListener('scroll', positionMenu, true);
    };
  }, [timezoneMenuOpen]);

  return {
    timezoneMenuOpen,
    timezoneMenuPlacement,
    timezoneTriggerRef,
    timezoneMenuRef,
    openTimezoneMenu,
    closeTimezoneMenu,
    handleTimezoneMenuKeyDown,
  };
};
