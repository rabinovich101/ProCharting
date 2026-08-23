import type { ConsoleResult } from "../admin-studio-data";

export interface ConsoleState {
  result: ConsoleResult | null;
  statement: string;
}

export const initialConsoleState: ConsoleState = { result: null, statement: "" };
