import type { Dispatch, SetStateAction } from 'react';

import type { ContentToolDialogState } from '@/features/chart/types/drawings';
import { DRAWING_TOOL_LABELS } from '../data/drawing-tool-catalog';

interface ContentToolDialogProps {
  contentToolDialog: ContentToolDialogState | null;
  contentToolDialogValue: string;
  contentToolDialogError: string;
  setContentToolDialogValue: Dispatch<SetStateAction<string>>;
  setContentToolDialogError: Dispatch<SetStateAction<string>>;
  closeContentToolDialog: () => void;
  submitContentToolDialog: () => void;
  handleContentImageFile: (file: File | null) => void;
}

/**
 * The modal that collects the payload for an image, post or idea drawing before it is
 * placed at the spot the user clicked.
 *
 * It calls three setters but **owns no state of its own**, which is the invariant the
 * chart's dirty gate depends on: `chart-workspace.tsx` marks the chart dirty on every
 * render of *itself*, so a child that updated its own state would re-render alone and the
 * chart would silently not repaint. The draft value, the validation message and all three
 * handlers belong to the workspace and are passed down — the handlers especially, since
 * they read the pane states, the magnet mode and the drawing factory.
 */
export function ContentToolDialog({
  contentToolDialog,
  contentToolDialogValue,
  contentToolDialogError,
  setContentToolDialogValue,
  setContentToolDialogError,
  closeContentToolDialog,
  submitContentToolDialog,
  handleContentImageFile,
}: ContentToolDialogProps) {
  if (!contentToolDialog) return null;

  const kind = contentToolDialog.kind;
  return (
    <div className="content-tool-overlay" role="presentation" onMouseDown={closeContentToolDialog}>
      <div
        className="content-tool-dialog"
        role="dialog"
        aria-label={`Add ${DRAWING_TOOL_LABELS[kind].toLowerCase()}`}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <strong>{kind === 'image' ? 'Add image' : kind === 'post' ? 'Add post' : 'Add idea'}</strong>
        {kind === 'image' ? (
          <label className="content-tool-file">
            <input
              type="file"
              accept="image/*"
              onChange={(event) => handleContentImageFile(event.target.files?.[0] ?? null)}
            />
            <span>Choose an image — PNG, JPG or GIF up to ~2 MB. It will be pinned to the spot you clicked.</span>
          </label>
        ) : (
          <label className="content-tool-field">
            <span>{kind === 'post' ? 'Link to an X post' : 'Idea title'}</span>
            <input
              type="text"
              autoFocus
              value={contentToolDialogValue}
              placeholder={kind === 'post' ? 'https://x.com/user/status/…' : 'My trade idea'}
              onChange={(event) => {
                setContentToolDialogValue(event.target.value);
                setContentToolDialogError('');
              }}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === 'Enter') submitContentToolDialog();
                if (event.key === 'Escape') closeContentToolDialog();
              }}
            />
          </label>
        )}
        {contentToolDialogError && <span className="content-tool-error">{contentToolDialogError}</span>}
        <div className="content-tool-actions">
          <button type="button" onClick={closeContentToolDialog}>
            Cancel
          </button>
          {kind !== 'image' && (
            <button type="button" className="content-tool-add" onClick={submitContentToolDialog}>
              Add
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
