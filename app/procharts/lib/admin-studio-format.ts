/** Pure presentation helpers for the admin database studio. */

import { isSensitiveColumn, SENSITIVE_VALUE_PLACEHOLDER } from "./admin-studio-sql";

const MAX_CELL_LENGTH = 160;

export interface CellValue {
  isNull: boolean;
  isTruncated: boolean;
  text: string;
  title: string | null;
}

const stringify = (value: unknown): string => {
  if (typeof value === "string") {
    return value;
  }

  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }

  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
};

export const formatCellValue = (columnName: string, value: unknown): CellValue => {
  if (value === null || value === undefined) {
    return { isNull: true, isTruncated: false, text: "NULL", title: null };
  }

  if (isSensitiveColumn(columnName)) {
    return { isNull: false, isTruncated: false, text: SENSITIVE_VALUE_PLACEHOLDER, title: "Value hidden by the studio" };
  }

  const text = stringify(value);

  if (text.length <= MAX_CELL_LENGTH) {
    return { isNull: false, isTruncated: false, text, title: null };
  }

  return {
    isNull: false,
    isTruncated: true,
    text: `${text.slice(0, MAX_CELL_LENGTH)}…`,
    title: text.slice(0, 2000),
  };
};

export const formatRowCount = (value: number, isExact: boolean): string =>
  `${isExact ? "" : "~"}${new Intl.NumberFormat("en").format(value)}`;

export const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }

  const units = ["B", "kB", "MB", "GB", "TB"];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;

  return `${value >= 100 || exponent === 0 ? Math.round(value) : value.toFixed(1)} ${units[exponent]}`;
};

/** Builds the studio's own query strings without dropping the active schema. */
export const buildStudioHref = (
  pathname: string,
  params: Record<string, string | number | null | undefined>
): string => {
  const search = new URLSearchParams();

  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined && value !== "") {
      search.set(key, String(value));
    }
  }

  const query = search.toString();
  return query ? `${pathname}?${query}` : pathname;
};
