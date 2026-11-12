'use client';

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { clamp } from '@/features/chart/lib/math';
import type { PriceScaleAppearance } from '@/features/chart/types/rendering';
import { useDismissLayer } from '@/lib/useDismissLayer';

interface FloatingMenuPlacement {
  paneIndex: number;
  left: number;
  top: number;
  maxHeight: number;
  compact?: boolean;
}

type PanePriceScaleAppearanceRef = Readonly<{
  current: ReadonlyArray<{
    readonly priceScaleAppearance: Readonly<Pick<PriceScaleAppearance, 'position'>>;
  }>;
}>;

export const usePriceScaleSettingsMenuController = (paneStatesRef: PanePriceScaleAppearanceRef) => {
  const [scaleSettingsPaneIndex, setScaleSettingsPaneIndex] = useState<number | null>(null);
  const [scaleSettingsSubmenu, setScaleSettingsSubmenu] = useState<'labels' | 'lines' | null>(null);
  const [scaleSettingsMenuPlacement, setScaleSettingsMenuPlacement] =
    useState<FloatingMenuPlacement | null>(null);
  const [scaleSettingsSubmenuPlacement, setScaleSettingsSubmenuPlacement] =
    useState<FloatingMenuPlacement | null>(null);
  const scaleSettingsTriggerRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const scaleSettingsMenuRefs = useRef<Array<HTMLDivElement | null>>([]);
  const scaleSettingsSubmenuMenuRefs = useRef<
    Array<Partial<Record<'labels' | 'lines', HTMLDivElement | null>>>
  >([]);
  const scaleSettingsSubmenuTriggerRefs = useRef<
    Array<Partial<Record<'labels' | 'lines', HTMLButtonElement | null>>>
  >([]);
  const closeScaleSettingsMenu = (paneIndex: number, restoreFocus = true) => {
    setScaleSettingsPaneIndex(null);
    setScaleSettingsSubmenu(null);
    setScaleSettingsMenuPlacement(null);
    setScaleSettingsSubmenuPlacement(null);
    if (restoreFocus) {
      window.requestAnimationFrame(() => scaleSettingsTriggerRefs.current[paneIndex]?.focus());
    }
  };
  const closeScaleSettingsSubmenu = (paneIndex: number, submenu: 'labels' | 'lines') => {
    setScaleSettingsSubmenu(null);
    setScaleSettingsSubmenuPlacement(null);
    window.requestAnimationFrame(() =>
      scaleSettingsSubmenuTriggerRefs.current[paneIndex]?.[submenu]?.focus(),
    );
  };
  const openScaleSettingsSubmenu = (paneIndex: number, submenu: 'labels' | 'lines') => {
    setScaleSettingsSubmenu(submenu);
    setScaleSettingsSubmenuPlacement(null);
  };
  const handleScaleSettingsMenuKeyDown = (
    paneIndex: number,
    event: ReactKeyboardEvent<HTMLDivElement>,
  ) => {
    // Escape belongs to the dismiss stack: the popup layer below closes the menu and returns focus
    // to the gear. Every other key stays in the menu, the Labels and Lines flyouts' too (they are
    // its React children), so the chart's hotkeys (E arms a drawing tool, Delete removes the
    // selected drawing, Ctrl/Cmd+Z undoes) cannot fire from it.
    if (event.key === 'Escape') return;
    event.stopPropagation();
    if (event.key === 'Tab') {
      window.requestAnimationFrame(() => closeScaleSettingsMenu(paneIndex, false));
      return;
    }
    if (event.key === 'ArrowRight') {
      const activeElement = document.activeElement;
      const submenu =
        activeElement instanceof HTMLButtonElement
          ? activeElement.dataset.scaleSettingsSubmenu
          : undefined;
      if (submenu !== 'labels' && submenu !== 'lines') return;

      event.preventDefault();
      openScaleSettingsSubmenu(paneIndex, submenu);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;

    const menuItems = Array.from(event.currentTarget.children).filter(
      (item): item is HTMLButtonElement =>
        item instanceof HTMLButtonElement &&
        ['menuitem', 'menuitemradio', 'menuitemcheckbox'].includes(
          item.getAttribute('role') ?? '',
        ) &&
        item.getAttribute('aria-disabled') !== 'true' &&
        !item.disabled,
    );
    if (menuItems.length === 0) return;

    event.preventDefault();
    const currentIndex = menuItems.findIndex((item) => item === document.activeElement);
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? menuItems.length - 1
          : event.key === 'ArrowUp'
            ? currentIndex <= 0
              ? menuItems.length - 1
              : currentIndex - 1
            : currentIndex < 0 || currentIndex === menuItems.length - 1
              ? 0
              : currentIndex + 1;

    menuItems[nextIndex]?.focus();
  };
  const handleScaleSettingsSubmenuKeyDown = (
    paneIndex: number,
    submenu: 'labels' | 'lines',
    event: ReactKeyboardEvent<HTMLDivElement>,
  ) => {
    if (event.key === 'Tab') {
      window.requestAnimationFrame(() => closeScaleSettingsMenu(paneIndex, false));
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeScaleSettingsSubmenu(paneIndex, submenu);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;

    const menuItems = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"], [role="menuitemcheckbox"]',
      ),
    ).filter((item) => item.getClientRects().length > 0);
    if (menuItems.length === 0) return;

    event.preventDefault();
    event.stopPropagation();
    const currentIndex = menuItems.findIndex((item) => item === document.activeElement);
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? menuItems.length - 1
          : event.key === 'ArrowUp'
            ? currentIndex <= 0
              ? menuItems.length - 1
              : currentIndex - 1
            : currentIndex < 0 || currentIndex === menuItems.length - 1
              ? 0
              : currentIndex + 1;
    menuItems[nextIndex]?.focus();
  };

  useDismissLayer({
    active: scaleSettingsPaneIndex !== null,
    priority: 'popup',
    onOutsidePointer: (event) => {
      if (scaleSettingsPaneIndex === null) return;
      if (
        !(event.target instanceof Element) ||
        !event.target.closest('[data-chart-scale-settings], [data-chart-scale-settings-overlay]')
      ) {
        closeScaleSettingsMenu(scaleSettingsPaneIndex, false);
      }
    },
    onEscape: (event) => {
      if (scaleSettingsPaneIndex === null) return;
      event.preventDefault();
      closeScaleSettingsMenu(scaleSettingsPaneIndex);
    },
  });
  useEffect(() => {
    if (
      scaleSettingsPaneIndex === null ||
      scaleSettingsMenuPlacement?.paneIndex !== scaleSettingsPaneIndex
    ) {
      return;
    }

    const focusFrame = window.requestAnimationFrame(() => {
      scaleSettingsMenuRefs.current[scaleSettingsPaneIndex]
        ?.querySelector<HTMLButtonElement>('[role="menuitemradio"][aria-checked="true"]')
        ?.focus();
    });
    return () => window.cancelAnimationFrame(focusFrame);
  }, [scaleSettingsPaneIndex, scaleSettingsMenuPlacement]);
  useEffect(() => {
    if (
      scaleSettingsPaneIndex === null ||
      !scaleSettingsSubmenu ||
      scaleSettingsSubmenuPlacement?.paneIndex !== scaleSettingsPaneIndex
    ) {
      return;
    }

    const focusFrame = window.requestAnimationFrame(() => {
      scaleSettingsSubmenuMenuRefs.current[scaleSettingsPaneIndex]?.[scaleSettingsSubmenu]
        ?.querySelector<HTMLButtonElement>('[role="menuitemcheckbox"]')
        ?.focus();
    });
    return () => window.cancelAnimationFrame(focusFrame);
  }, [scaleSettingsPaneIndex, scaleSettingsSubmenu, scaleSettingsSubmenuPlacement]);
  useEffect(() => {
    if (scaleSettingsPaneIndex === null) return;

    const paneIndex = scaleSettingsPaneIndex;
    const positionMenus = () => {
      const trigger = scaleSettingsTriggerRefs.current[paneIndex];
      const menu = scaleSettingsMenuRefs.current[paneIndex];
      if (!trigger || !menu) return;

      const viewportMargin = 8;
      const menuGap = 6;
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      const viewportTop = Math.max(
        viewportMargin,
        (document.querySelector<HTMLElement>('.chart-topbar')?.getBoundingClientRect().bottom ??
          0) + viewportMargin,
      );
      const usableViewportHeight = Math.max(1, viewportHeight - viewportTop - viewportMargin);
      const triggerBounds = trigger.getBoundingClientRect();
      const menuWidth = Math.min(menu.offsetWidth || 255, viewportWidth - viewportMargin * 2);
      const naturalMenuHeight = Math.min(
        menu.scrollHeight || menu.offsetHeight || 450,
        usableViewportHeight,
      );
      const roomAbove = Math.max(0, triggerBounds.top - menuGap - viewportTop);
      const roomBelow = Math.max(
        0,
        viewportHeight - triggerBounds.bottom - menuGap - viewportMargin,
      );
      const minimumUsefulHeight = Math.min(160, naturalMenuHeight);
      const openAbove = roomAbove >= minimumUsefulHeight || roomAbove >= roomBelow;
      const maxHeight = Math.max(1, openAbove ? roomAbove : roomBelow);
      const renderedHeight = Math.min(naturalMenuHeight, maxHeight);
      const preferredLeft =
        paneStatesRef.current[paneIndex]?.priceScaleAppearance.position === 'left'
          ? triggerBounds.left
          : triggerBounds.right - menuWidth;
      const left = clamp(
        preferredLeft,
        viewportMargin,
        Math.max(viewportMargin, viewportWidth - viewportMargin - menuWidth),
      );
      const top = clamp(
        openAbove ? triggerBounds.top - menuGap - renderedHeight : triggerBounds.bottom + menuGap,
        viewportTop,
        Math.max(viewportTop, viewportHeight - viewportMargin - renderedHeight),
      );
      const nextMenuPlacement: FloatingMenuPlacement = {
        paneIndex,
        left,
        top,
        maxHeight,
      };
      setScaleSettingsMenuPlacement((current) =>
        current &&
        current.paneIndex === nextMenuPlacement.paneIndex &&
        current.left === nextMenuPlacement.left &&
        current.top === nextMenuPlacement.top &&
        current.maxHeight === nextMenuPlacement.maxHeight
          ? current
          : nextMenuPlacement,
      );

      if (!scaleSettingsSubmenu) {
        setScaleSettingsSubmenuPlacement(null);
        return;
      }

      const submenu = scaleSettingsSubmenuMenuRefs.current[paneIndex]?.[scaleSettingsSubmenu];
      if (!submenu) return;
      const submenuWidth = Math.min(submenu.offsetWidth || 330, viewportWidth - viewportMargin * 2);
      const naturalSubmenuHeight = Math.min(
        submenu.scrollHeight || submenu.offsetHeight || 340,
        usableViewportHeight,
      );
      const submenuMaxHeight = usableViewportHeight;
      const submenuGap = 4;
      const roomOnLeft = left - viewportMargin - submenuGap;
      const roomOnRight = viewportWidth - viewportMargin - (left + menuWidth) - submenuGap;
      const prefersRight =
        paneStatesRef.current[paneIndex]?.priceScaleAppearance.position === 'left';
      const fitsPreferred = (prefersRight ? roomOnRight : roomOnLeft) >= submenuWidth;
      const fitsOpposite = (prefersRight ? roomOnLeft : roomOnRight) >= submenuWidth;
      const compact =
        viewportWidth < 660 || viewportHeight < 520 || (!fitsPreferred && !fitsOpposite);
      const openRight = fitsPreferred
        ? prefersRight
        : fitsOpposite
          ? !prefersRight
          : roomOnRight >= roomOnLeft;
      const submenuLeft = compact
        ? viewportMargin
        : clamp(
            openRight ? left + menuWidth + submenuGap : left - submenuGap - submenuWidth,
            viewportMargin,
            Math.max(viewportMargin, viewportWidth - viewportMargin - submenuWidth),
          );
      const submenuTop = clamp(
        top,
        viewportTop,
        Math.max(viewportTop, viewportHeight - viewportMargin - naturalSubmenuHeight),
      );
      const nextSubmenuPlacement: FloatingMenuPlacement = {
        paneIndex,
        left: submenuLeft,
        top: submenuTop,
        maxHeight: submenuMaxHeight,
        compact,
      };
      setScaleSettingsSubmenuPlacement((current) =>
        current &&
        current.paneIndex === nextSubmenuPlacement.paneIndex &&
        current.left === nextSubmenuPlacement.left &&
        current.top === nextSubmenuPlacement.top &&
        current.maxHeight === nextSubmenuPlacement.maxHeight &&
        current.compact === nextSubmenuPlacement.compact
          ? current
          : nextSubmenuPlacement,
      );
    };

    const placementFrame = window.requestAnimationFrame(positionMenus);
    window.addEventListener('resize', positionMenus);
    // Capture phase so this fires for every scroller on the page, and passive because
    // positionMenus only measures and sets state — it never cancels the scroll.
    window.addEventListener('scroll', positionMenus, { capture: true, passive: true });
    return () => {
      window.cancelAnimationFrame(placementFrame);
      window.removeEventListener('resize', positionMenus);
      window.removeEventListener('scroll', positionMenus, true);
    };
  }, [paneStatesRef, scaleSettingsPaneIndex, scaleSettingsSubmenu]);

  return {
    closeScaleSettingsMenu,
    closeScaleSettingsSubmenu,
    handleScaleSettingsMenuKeyDown,
    handleScaleSettingsSubmenuKeyDown,
    openScaleSettingsSubmenu,
    scaleSettingsMenuPlacement,
    scaleSettingsMenuRefs,
    scaleSettingsPaneIndex,
    scaleSettingsSubmenu,
    scaleSettingsSubmenuMenuRefs,
    scaleSettingsSubmenuPlacement,
    scaleSettingsSubmenuTriggerRefs,
    scaleSettingsTriggerRefs,
    setScaleSettingsMenuPlacement,
    setScaleSettingsPaneIndex,
    setScaleSettingsSubmenu,
    setScaleSettingsSubmenuPlacement,
  };
};
