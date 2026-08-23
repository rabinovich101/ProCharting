"use client";

import { useActionState } from "react";
import { formatCellValue } from "../../../../lib/admin-studio-format";
import { runStudioQueryAction } from "./actions";
import { initialConsoleState } from "./console-state";

const PLACEHOLDER = `select table_name, column_name, data_type
from information_schema.columns
where table_schema = 'public'
order by table_name, ordinal_position
limit 50`;

export function SqlConsole({ initialStatement }: { initialStatement: string }) {
  const [state, formAction, isPending] = useActionState(runStudioQueryAction, {
    ...initialConsoleState,
    statement: initialStatement,
  });
  const result = state.result;

  return (
    <div className="admin-studio-console">
      <form action={formAction}>
        <label className="admin-studio-console-label" htmlFor="admin-studio-statement">
          Statement
        </label>
        <textarea
          className="admin-studio-editor"
          defaultValue={state.statement || initialStatement}
          id="admin-studio-statement"
          name="statement"
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          placeholder={PLACEHOLDER}
          spellCheck={false}
        />
        <div className="admin-studio-console-actions">
          <button className="admin-ghost-button" disabled={isPending} type="submit">
            {isPending ? "Running…" : "Run statement"}
          </button>
          <span className="admin-eyebrow">Ctrl/Cmd + Enter submits</span>
        </div>
      </form>

      <p className="admin-studio-notice" data-tone="info">
        Read-only console. One statement per run; <code>select</code>, <code>with</code>,{" "}
        <code>table</code>, <code>values</code>, <code>explain</code> and <code>show</code> only, capped
        at 500 rows.
      </p>

      {result?.error ? (
        <p className="admin-studio-notice" data-tone="danger">
          {result.error}
        </p>
      ) : null}

      {result && !result.error ? (
        result.rows.length === 0 ? (
          <p className="admin-studio-empty">The statement ran and returned no rows.</p>
        ) : (
          <div className="admin-studio-well">
            <table className="admin-studio-table">
              <thead>
                <tr>
                  {result.columns.map((column) => (
                    <th key={column} scope="col">
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {result.columns.map((column) => {
                      const cell = formatCellValue(column, row[column]);

                      return (
                        <td
                          className={cell.isNull ? "mono admin-studio-null" : "mono"}
                          key={column}
                          title={cell.title ?? undefined}
                        >
                          {cell.text}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : null}
    </div>
  );
}
