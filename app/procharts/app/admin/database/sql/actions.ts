"use server";

import { cookies } from "next/headers";
import { verifyAdminCookieValue } from "../../../../lib/admin-access";
import { ADMIN_SESSION_COOKIE } from "../../../../lib/admin-session";
import { runConsoleQuery } from "../admin-studio-data";
import type { ConsoleState } from "./console-state";

/**
 * Server actions are their own endpoints, so the admin session is verified here
 * again rather than relying on the page that rendered the form.
 */
export const runStudioQueryAction = async (
  _previous: ConsoleState,
  formData: FormData
): Promise<ConsoleState> => {
  const statement = String(formData.get("statement") ?? "");
  const cookieStore = await cookies();
  const hasAdminSession = await verifyAdminCookieValue(cookieStore.get(ADMIN_SESSION_COOKIE)?.value);

  if (!hasAdminSession) {
    return {
      result: {
        columns: [],
        error: "Admin session expired. Reload the page and sign in again.",
        executedStatement: null,
        rows: [],
      },
      statement,
    };
  }

  return { result: await runConsoleQuery(statement), statement };
};
