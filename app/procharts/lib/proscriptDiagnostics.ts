import { ProScriptError, compileProScript } from './strategy';

export interface ProScriptDiagnostic {
  /** 1-based source line, or null for errors the compiler cannot pin to a row. */
  line: number | null;
  message: string;
}

/* The compiler prefixes its own "Line N: " onto messages it can place. The editor
   renders the line number as its own element beside the message, so strip it. */
const LINE_PREFIX = /^Line \d+:\s*/;

/**
 * Compile a ProScript strategy purely to find out where it breaks. Returns null
 * when the source compiles — and for an empty source, which is not a mistake yet.
 */
export const readProScriptDiagnostic = (source: string): ProScriptDiagnostic | null => {
  if (!source.trim()) return null;

  try {
    compileProScript(source);
    return null;
  } catch (error) {
    if (error instanceof ProScriptError) {
      return { line: error.line, message: error.message.replace(LINE_PREFIX, '') };
    }
    return {
      line: null,
      message: error instanceof Error ? error.message : 'This strategy could not be parsed.',
    };
  }
};
