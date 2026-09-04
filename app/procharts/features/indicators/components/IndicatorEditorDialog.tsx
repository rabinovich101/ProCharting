'use client';

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  DEFAULT_PROSCRIPT_INDICATOR_SOURCE,
  ProScriptError,
  compileProScriptIndicator,
  type CompiledProScriptIndicator,
} from '@/lib/strategy';
import { useDismissLayer } from '@/lib/useDismissLayer';
import styles from './IndicatorEditorDialog.module.css';

interface IndicatorEditorDialogProps {
  open: boolean;
  onClose: () => void;
  onSave: (program: CompiledProScriptIndicator) => Promise<void>;
}

export function IndicatorEditorDialog({ open, onClose, onSave }: IndicatorEditorDialogProps) {
  const titleId = useId();
  const sourceId = useId();
  const sourceHintId = useId();
  const errorId = useId();
  const guideId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const publishingRef = useRef(false);
  const [source, setSource] = useState(DEFAULT_PROSCRIPT_INDICATOR_SOURCE);
  const [compilerError, setCompilerError] = useState<string | null>(null);
  const [isPublishing, setIsPublishing] = useState(false);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Escape is owned by the shared dismiss stack at `modal` priority, which is
  // what now guarantees the dialog wins it. The capture-phase listener below
  // keeps only the Tab focus trap; it used to also call stopImmediatePropagation
  // on Escape purely to outrank the workspace's own Escape handlers.
  useDismissLayer({
    active: open,
    priority: 'modal',
    onEscape: (event) => {
      event.preventDefault();
      if (!publishingRef.current) onCloseRef.current();
    },
  });

  useEffect(() => {
    if (!open) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    textareaRef.current?.focus();

    const handleDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;

      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not(:disabled), textarea:not(:disabled), input:not(:disabled), select:not(:disabled), [href], [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.getClientRects().length > 0);
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable.at(-1)!;
      const activeElement = document.activeElement;
      if (event.shiftKey && (activeElement === first || !dialog.contains(activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleDocumentKeyDown, true);

    return () => {
      document.removeEventListener('keydown', handleDocumentKeyDown, true);
      const previousFocus = previousFocusRef.current;
      previousFocusRef.current = null;
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [open]);

  const handleIndicatorSave = useCallback(async () => {
    if (publishingRef.current) return;

    let program: CompiledProScriptIndicator;

    try {
      program = compileProScriptIndicator(source);
    } catch (error) {
      setCompilerError(
        error instanceof ProScriptError ? error.message : 'The indicator could not be compiled.',
      );
      return;
    }

    setCompilerError(null);
    publishingRef.current = true;
    setIsPublishing(true);
    try {
      await onSave(program);
      setSource(DEFAULT_PROSCRIPT_INDICATOR_SOURCE);
      onClose();
    } catch (error) {
      setCompilerError(
        error instanceof Error ? error.message : 'The indicator could not be published.',
      );
    } finally {
      publishingRef.current = false;
      setIsPublishing(false);
    }
  }, [onClose, onSave, source]);

  const handleSourceChange = (nextSource: string) => {
    setSource(nextSource);
    setCompilerError(null);
  };

  const handleSourceKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      void handleIndicatorSave();
    }
  };

  const restoreExample = () => {
    handleSourceChange(DEFAULT_PROSCRIPT_INDICATOR_SOURCE);
    textareaRef.current?.focus();
  };

  if (!open) return null;

  return (
    <div
      className={styles.backdrop}
      onMouseDown={(event) => {
        if (!isPublishing && event.target === event.currentTarget) onClose();
      }}
    >
      <div
        aria-labelledby={titleId}
        aria-modal="true"
        aria-busy={isPublishing}
        className={styles.dialog}
        ref={dialogRef}
        role="dialog"
      >
        <header className={styles.header}>
          <div className={styles.heading}>
            <div className={styles.titleRow}>
              <h2 className={styles.title} id={titleId}>
                Publish indicator
              </h2>
              <span className={styles.badge}>ProScript v1</span>
            </div>
            <p className={styles.subtitle}>
              Publish a chart study for everyone, then add it to this chart.
            </p>
          </div>
          <button
            aria-label="Close Publish indicator dialog"
            className={styles.closeButton}
            disabled={isPublishing}
            onClick={onClose}
            type="button"
          >
            <span aria-hidden="true">×</span>
          </button>
        </header>

        <div className={styles.content}>
          <section className={styles.editorPanel}>
            <div className={styles.editorHeader}>
              <label className={styles.sourceLabel} htmlFor={sourceId}>
                ProScript indicator source
              </label>
              <span className={styles.lineCount}>{source.split('\n').length} lines</span>
            </div>
            <textarea
              aria-describedby={compilerError ? `${sourceHintId} ${errorId}` : sourceHintId}
              aria-invalid={compilerError ? 'true' : undefined}
              aria-keyshortcuts="Control+Enter Meta+Enter"
              autoCapitalize="off"
              autoComplete="off"
              autoCorrect="off"
              className={styles.source}
              disabled={isPublishing}
              id={sourceId}
              onChange={(event) => handleSourceChange(event.target.value)}
              onKeyDown={handleSourceKeyDown}
              ref={textareaRef}
              spellCheck={false}
              value={source}
            />
            {compilerError && (
              <div className={styles.compilerError} id={errorId} role="alert">
                {compilerError}
              </div>
            )}
            <div className={styles.editorHint} id={sourceHintId}>
              <span>Statements run from top to bottom.</span>
              <span>Ctrl/⌘ Enter to publish</span>
            </div>
          </section>

          <aside aria-labelledby={guideId} className={styles.guide}>
            <div className={styles.guideHeading}>
              <span className={styles.guideMarker} aria-hidden="true">
                {`{ }`}
              </span>
              <div>
                <h3 id={guideId}>Syntax guide</h3>
                <p>Define each series before you plot it.</p>
              </div>
            </div>

            <ul className={styles.syntaxList}>
              <li>
                <span>Indicator declaration</span>
                <code>indicator &quot;Momentum&quot;</code>
              </li>
              <li>
                <span>Chart placement</span>
                <code>overlay = true</code>
                <code>overlay = false</code>
                <small>True draws on price; false opens an oscillator pane.</small>
              </li>
              <li>
                <span>Series</span>
                <code>ma = sma(close, 20)</code>
                <code>trend = ema(close, 9)</code>
                <code>strength = rsi(close, 14)</code>
              </li>
              <li>
                <span>Output</span>
                <code>plot ma</code>
              </li>
            </ul>
          </aside>
        </div>

        <footer className={styles.actions}>
          <button
            className={styles.restoreButton}
            disabled={isPublishing}
            onClick={restoreExample}
            type="button"
          >
            Restore example
          </button>
          <div className={styles.actionGroup}>
            <button
              className={styles.cancelButton}
              disabled={isPublishing}
              onClick={onClose}
              type="button"
            >
              Cancel
            </button>
            <button
              aria-keyshortcuts="Control+Enter Meta+Enter"
              className={styles.saveButton}
              disabled={isPublishing}
              onClick={() => {
                void handleIndicatorSave();
              }}
              type="button"
            >
              {isPublishing ? 'Publishing…' : 'Publish and add to chart'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
