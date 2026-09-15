/**
 * The name a study will be published under, read back out of the source.
 *
 * A published indicator is named by its declaration -- `indicator "EMA ribbon"`, or
 * `indicator("EMA ribbon")` in the Python dialect -- and by nothing else. There is
 * deliberately no name field beside the editor: two names for one study is one too
 * many, and a field would have to win or lose against the declaration on every save.
 *
 * This reader exists so the editor can say what the declaration currently means
 * while it is still being typed. It is display only. The authority is the compiler
 * (ProScript in the browser, the AST-only service for Python), which is stricter --
 * it also rejects a second declaration, an empty name and a name over 80 characters.
 */

const BARE_DECLARATION = /^\s*indicator\s+(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/;
const CALL_DECLARATION = /^\s*indicator\s*\(\s*(?:"([^"]*)"|'([^']*)')\s*[,)]/;

export const readIndicatorName = (source: string): string | null => {
  for (const line of source.split('\n')) {
    const match = BARE_DECLARATION.exec(line) ?? CALL_DECLARATION.exec(line);
    if (!match) continue;

    const name = (match[1] ?? match[2] ?? '').trim();
    if (name) return name;
  }

  return null;
};
