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
} from '@/lib/strategy';
import type {
  IndicatorLanguage,
  PublishIndicatorRequest,
  SharedProScriptIndicator,
} from '@/lib/sharedIndicators';
import { useDismissLayer } from '@/lib/useDismissLayer';
import { readIndicatorName } from '../indicatorName';
import {
  DEFAULT_PYTHON_INDICATOR_SOURCE,
  PROSCRIPT_INDICATOR_SYNTAX,
  PYTHON_INDICATOR_GUIDE_NOTE,
  PYTHON_INDICATOR_SYNTAX,
} from '../pythonIndicator';
import styles from './IndicatorEditorDialog.module.css';

interface IndicatorEditorDialogProps {
  open: boolean;
  /**
   * The published study being rewritten, or null when publishing a new one. An
   * edit opens in the dialect it was written in, holding what its author typed --
   * not the lowered ProScript the library stores.
   */
  editing?: SharedProScriptIndicator | null;
  onClose: () => void;
  onSave: (program: PublishIndicatorRequest) => Promise<void>;
}

const DEFAULT_SOURCES: Record<IndicatorLanguage, string> = {
  proscript: DEFAULT_PROSCRIPT_INDICATOR_SOURCE,
  python: DEFAULT_PYTHON_INDICATOR_SOURCE,
};

const openingSources = (
  editing: SharedProScriptIndicator | null | undefined,
): Record<IndicatorLanguage, string> =>
  editing ? { ...DEFAULT_SOURCES, [editing.language]: editing.authoredSource } : DEFAULT_SOURCES;

const LANGUAGE_LABELS: Record<IndicatorLanguage, string> = {
  proscript: 'ProScript',
  python: 'Python Beta',
};

export function IndicatorEditorDialog({
  open,
  editing = null,
  onClose,
  onSave,
}: IndicatorEditorDialogProps) {
  const titleId = useId();
  const sourceId = useId();
  const sourceHintId = useId();
  const errorId = useId();
  const guideId = useId();
  const languageId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const publishingRef = useRef(false);
  // One buffer per language, so switching back does not throw away what was
  // written -- the two dialects share nothing a converter could carry across.
  const [sources, setSources] = useState<Record<IndicatorLanguage, string>>(() =>
    openingSources(editing),
  );
  const [language, setLanguage] = useState<IndicatorLanguage>(editing?.language ?? 'proscript');
  const [compilerError, setCompilerError] = useState<string | null>(null);
  const [isPublishing, setIsPublishing] = useState(false);
  const source = sources[language];
  // Display only: the compiler is the authority on the name, and it runs at publish.
  const indicatorName = readIndicatorName(source);
  const title = editing ? 'Edit indicator' : 'Publish indicator';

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

    // ProScript compiles here so a typo never costs a round trip. Python cannot:
    // its compiler is the isolated AST-only service, reachable only server-side,
    // so the publish request is what validates it and its error lands in the same
    // strip.
    if (language === 'proscript') {
      try {
        compileProScriptIndicator(source);
      } catch (error) {
        setCompilerError(
          error instanceof ProScriptError ? error.message : 'The indicator could not be compiled.',
        );
        return;
      }
    }

    setCompilerError(null);
    publishingRef.current = true;
    setIsPublishing(true);
    try {
      await onSave({ language, source });
      setSources(openingSources(editing));
      onClose();
    } catch (error) {
      setCompilerError(
        error instanceof Error ? error.message : 'The indicator could not be published.',
      );
    } finally {
      publishingRef.current = false;
      setIsPublishing(false);
    }
  }, [editing, language, onClose, onSave, source]);

  const handleSourceChange = (nextSource: string) => {
    setSources((current) => ({ ...current, [language]: nextSource }));
    setCompilerError(null);
  };

  const handleLanguageChange = (nextLanguage: IndicatorLanguage) => {
    setLanguage(nextLanguage);
    setCompilerError(null);
  };

  const handleSourceKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      void handleIndicatorSave();
    }
  };

  // Publishing, this throws the buffer away for the worked example. Editing, the
  // example is not what the author wants back -- what they published is.
  const restoreExample = () => {
    handleSourceChange(openingSources(editing)[language]);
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
                {title}
              </h2>
              <span className={styles.badge}>
                {language === 'python' ? 'Python beta · AST-only' : 'ProScript v1'}
              </span>
            </div>
            <p className={styles.subtitle}>
              {editing
                ? 'Rewrite the study everyone sees. The charts using it follow.'
                : 'Publish a chart study for everyone, then add it to this chart.'}
            </p>
          </div>
          <button
            aria-label={`Close ${title} dialog`}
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
                {LANGUAGE_LABELS[language]} indicator source
              </label>
              <span className={styles.editorHeaderSpacer} />
              <label className={styles.languageField} htmlFor={languageId}>
                <span>Language</span>
                <select
                  disabled={isPublishing}
                  id={languageId}
                  onChange={(event) =>
                    handleLanguageChange(event.currentTarget.value as IndicatorLanguage)
                  }
                  value={language}
                >
                  <option value="proscript">ProScript</option>
                  <option value="python">Python Beta</option>
                </select>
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
            {/* code-editor-name (DESIGN.md -> Code editor -> The name readout). The
                declaration is the only place a study is named, so the footer reads it
                back while it can still be changed. */}
            <div className={styles.editorHint} id={sourceHintId}>
              <span
                className={`${styles.nameReadout}${indicatorName ? '' : ` ${styles.nameReadoutUnset}`}`}
              >
                <em>Publishes as</em>
                <b>
                  {indicatorName ??
                    (language === 'python'
                      ? 'name it: indicator("Name")'
                      : 'name it: indicator "Name"')}
                </b>
              </span>
              <span className={styles.hintShortcut}>
                Ctrl/⌘ Enter to {editing ? 'save' : 'publish'}
              </span>
            </div>
          </section>

          <aside aria-labelledby={guideId} className={styles.guide}>
            <div className={styles.guideHeading}>
              <span className={styles.guideMarker} aria-hidden="true">
                {language === 'python' ? 'py' : `{ }`}
              </span>
              <div>
                <h3 id={guideId}>Syntax guide</h3>
                <p>
                  {language === 'python'
                    ? PYTHON_INDICATOR_GUIDE_NOTE
                    : 'Define each series before you plot it.'}
                </p>
              </div>
            </div>

            <ul className={styles.syntaxList}>
              {(language === 'python'
                ? PYTHON_INDICATOR_SYNTAX
                : PROSCRIPT_INDICATOR_SYNTAX
              ).map((entry) => (
                <li key={entry.label}>
                  <span>{entry.label}</span>
                  {entry.lines.map((line) => (
                    <code key={line}>{line}</code>
                  ))}
                  {entry.note && <small>{entry.note}</small>}
                </li>
              ))}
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
            {editing ? 'Revert to published' : 'Restore example'}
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
              {isPublishing
                ? editing
                  ? 'Saving…'
                  : 'Publishing…'
                : editing
                  ? 'Save changes'
                  : 'Publish and add to chart'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
