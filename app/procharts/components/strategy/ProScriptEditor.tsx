'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { ProScriptDiagnostic } from '@/lib/proscriptDiagnostics';
import styles from './ProScriptEditor.module.css';

interface ProScriptEditorProps {
  /** Id of the element describing the field (the pane footer hint). */
  describedBy?: string;
  /** Where the source breaks, or null when it compiles. */
  diagnostic: ProScriptDiagnostic | null;
  /** Frozen while a run is in flight — readable, not editable. */
  disabled?: boolean;
  /** Id of the textarea, so the pane header's <label> can point at it. */
  id: string;
  onChange: (nextSource: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  value: string;
}

const lineOffset = (source: string, line: number) => {
  let offset = 0;
  for (let index = 1; index < line; index += 1) {
    const nextBreak = source.indexOf('\n', offset);
    if (nextBreak === -1) return offset;
    offset = nextBreak + 1;
  }
  return offset;
};

const lineAtOffset = (source: string, offset: number) => {
  let line = 1;
  for (let index = 0; index < offset; index += 1) {
    if (source.charCodeAt(index) === 10) line += 1;
  }
  return line;
};

/**
 * A textarea cannot own a gutter, so it gets wrapped in one: a fixed-row-height,
 * non-wrapping source field over a scroll-synced column of line numbers and a
 * single positioned row wash marking the line the compiler stopped on.
 *
 * Design system: `code-editor` — design/DESIGN.md § Workbench, drawn in
 * design/gallery/components/code-editor.html.
 */
export function ProScriptEditor({
  describedBy,
  diagnostic,
  disabled = false,
  id,
  onChange,
  onKeyDown,
  value,
}: ProScriptEditorProps) {
  const gutterRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const sourceRef = useRef<HTMLTextAreaElement>(null);
  const [caretLine, setCaretLine] = useState(1);

  const lineCount = useMemo(() => value.split('\n').length, [value]);
  const diagnosticId = `${id}-diagnostic`;

  /* A stale diagnostic can outlive the line it pointed at by a keystroke, and a
     wash floating past the end of the source is worse than no wash at all. */
  const errorLine =
    diagnostic?.line != null && diagnostic.line <= lineCount ? diagnostic.line : null;

  /* Written straight to the DOM: re-rendering 400 gutter rows on every scroll
     frame is the one thing that would make this feel cheap. */
  const syncScroll = useCallback(() => {
    const source = sourceRef.current;
    if (!source) return;
    const offset = `translateY(${-source.scrollTop}px)`;
    if (gutterRef.current) gutterRef.current.style.transform = offset;
    if (overlayRef.current) overlayRef.current.style.transform = offset;
  }, []);

  const syncCaret = useCallback(() => {
    const source = sourceRef.current;
    if (!source) return;
    setCaretLine(lineAtOffset(source.value, source.selectionStart));
  }, []);

  /* Replacing the whole source (Restore example, a restored run) resets scroll
     without firing onScroll. */
  useLayoutEffect(syncScroll, [syncScroll, value]);

  useEffect(() => {
    if (!disabled) return;
    setCaretLine(1);
  }, [disabled]);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }

    event.preventDefault();
    const source = event.currentTarget;
    const { selectionEnd, selectionStart } = source;
    onChange(`${value.slice(0, selectionStart)}  ${value.slice(selectionEnd)}`);
    window.requestAnimationFrame(() => {
      source.setSelectionRange(selectionStart + 2, selectionStart + 2);
      syncCaret();
    });
  };

  const revealDiagnosticLine = () => {
    const source = sourceRef.current;
    if (!source || errorLine == null) return;

    const start = lineOffset(source.value, errorLine);
    const lineBreak = source.value.indexOf('\n', start);
    source.focus();
    source.setSelectionRange(start, lineBreak === -1 ? source.value.length : lineBreak);

    /* Read the row height back out of CSS rather than duplicating it here. */
    const rowHeight = Number.parseFloat(window.getComputedStyle(source).lineHeight) || 0;
    const rowTop = (errorLine - 1) * rowHeight;
    if (rowTop < source.scrollTop || rowTop + rowHeight > source.scrollTop + source.clientHeight) {
      source.scrollTop = Math.max(0, rowTop - source.clientHeight / 2);
    }
    syncScroll();
    setCaretLine(errorLine);
  };

  return (
    <div className={styles.editor}>
      <div className={styles.surface}>
        <div aria-hidden="true" className={styles.gutter}>
          <div className={styles.gutterBody} ref={gutterRef}>
            {Array.from({ length: lineCount }, (_, index) => index + 1).map((line) => (
              <div
                className={styles.number}
                data-caret={!disabled && line === caretLine ? 'true' : undefined}
                data-error={line === errorLine ? 'true' : undefined}
                key={line}
              >
                {line}
              </div>
            ))}
          </div>
        </div>

        <div className={styles.well}>
          <div aria-hidden="true" className={styles.overlay}>
            <div ref={overlayRef}>
              {errorLine != null ? (
                <div
                  className={styles.errorRow}
                  style={{
                    top: `calc(var(--editor-pad-y) + ${errorLine - 1} * var(--editor-line))`,
                  }}
                />
              ) : null}
            </div>
          </div>

          <textarea
            aria-describedby={describedBy}
            aria-errormessage={diagnostic ? diagnosticId : undefined}
            aria-invalid={diagnostic ? true : undefined}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            className={styles.source}
            disabled={disabled}
            id={id}
            onChange={(event) => onChange(event.target.value)}
            onClick={syncCaret}
            onKeyDown={handleKeyDown}
            onKeyUp={syncCaret}
            onScroll={syncScroll}
            onSelect={syncCaret}
            ref={sourceRef}
            spellCheck={false}
            value={value}
            wrap="off"
          />
        </div>
      </div>

      {diagnostic ? (
        <button
          aria-live="polite"
          className={styles.diagnostic}
          id={diagnosticId}
          onClick={revealDiagnosticLine}
          role="status"
          type="button"
        >
          <span className={styles.diagnosticLine}>
            {errorLine == null ? 'Source' : `Line ${errorLine}`}
          </span>
          <span className={styles.diagnosticMessage}>{diagnostic.message}</span>
        </button>
      ) : null}
    </div>
  );
}
