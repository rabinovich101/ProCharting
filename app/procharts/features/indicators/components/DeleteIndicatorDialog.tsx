'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { SharedProScriptIndicator } from '@/lib/sharedIndicators';
import { useDismissLayer } from '@/lib/useDismissLayer';
import styles from './DeleteIndicatorDialog.module.css';

interface DeleteIndicatorDialogProps {
  /** The published study to take down; the dialog is not rendered without one. */
  indicator: SharedProScriptIndicator;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}

/**
 * The confirm for taking a published study out of the shared library.
 *
 * A confirm earns a dialog only when the action is irreversible *and* reaches other
 * people (DESIGN.md § Modal → The destructive confirm). Removing a symbol from a
 * watchlist gets none; this does. So it names the study in the title and states the
 * consequences in full — including the one the server cannot reach, which is that
 * anyone who already added it keeps their own copy.
 */
export function DeleteIndicatorDialog({
  indicator,
  onCancel,
  onConfirm,
}: DeleteIndicatorDialogProps) {
  const titleId = useId();
  const bodyId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  const deletingRef = useRef(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  useDismissLayer({
    active: true,
    priority: 'modal',
    onEscape: (event) => {
      event.preventDefault();
      if (!deletingRef.current) onCancelRef.current();
    },
  });

  useEffect(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Focus lands on Cancel, not on the commit: the safe answer is the one a
    // stray Enter should give.
    dialogRef.current?.querySelector<HTMLButtonElement>('[data-initial-focus]')?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;

      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>('button:not(:disabled)'),
      ).filter((element) => element.getClientRects().length > 0);
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable.at(-1)!;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      const previousFocus = previousFocusRef.current;
      previousFocusRef.current = null;
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);

  const handleConfirm = useCallback(async () => {
    if (deletingRef.current) return;

    deletingRef.current = true;
    setIsDeleting(true);
    setError(null);
    try {
      await onConfirm();
    } catch (deleteError) {
      setError(
        deleteError instanceof Error
          ? deleteError.message
          : 'The indicator could not be deleted.',
      );
      confirmRef.current?.focus();
    } finally {
      deletingRef.current = false;
      setIsDeleting(false);
    }
  }, [onConfirm]);

  return (
    <div
      className={styles.backdrop}
      onMouseDown={(event) => {
        if (!isDeleting && event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        aria-busy={isDeleting}
        aria-describedby={bodyId}
        aria-labelledby={titleId}
        aria-modal="true"
        className={styles.dialog}
        ref={dialogRef}
        role="alertdialog"
      >
        <header className={styles.header}>
          <h2 className={styles.title} id={titleId}>
            Delete “{indicator.title}”?
          </h2>
          <button
            aria-label="Close Delete indicator dialog"
            className={styles.closeButton}
            disabled={isDeleting}
            onClick={onCancel}
            type="button"
          >
            <span aria-hidden="true">×</span>
          </button>
        </header>

        <div className={styles.body} id={bodyId}>
          <p>
            It comes out of the community library for everyone, and off your own charts.
            Anyone who already added it keeps the copy on their chart. This cannot be
            undone.
          </p>
          {error && (
            <div className={styles.error} role="alert">
              {error}
            </div>
          )}
        </div>

        <footer className={styles.actions}>
          <button
            className={styles.cancelButton}
            data-initial-focus="true"
            disabled={isDeleting}
            onClick={onCancel}
            type="button"
          >
            Cancel
          </button>
          <button
            className={styles.deleteButton}
            disabled={isDeleting}
            onClick={() => {
              void handleConfirm();
            }}
            ref={confirmRef}
            type="button"
          >
            {isDeleting ? 'Deleting…' : 'Delete indicator'}
          </button>
        </footer>
      </div>
    </div>
  );
}
