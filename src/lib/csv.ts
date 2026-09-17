/**
 * CSV export helpers for account data.
 *
 * Provider-controlled strings can start with a spreadsheet formula character
 * (`=`, `+`, `-`, `@`) or with an invisible prefix (tab, CR, LF, whitespace)
 * that a spreadsheet strips before evaluating the cell. Every exported string
 * is quoted, and strings with a formula or invisible prefix are neutralized
 * with a leading apostrophe; JavaScript numbers are written as numbers so
 * exported values keep their numeric type.
 */

export type CsvValue = string | number | boolean | null | undefined;

// A cell is evaluated as a formula when it begins with one of these after any
// leading padding a spreadsheet strips first (the classic evasion).
const FORMULA_PREFIX = /^[\s\u00a0\ufeff]*[=+\-@]/;
// Invisible leading characters a parser may drop before evaluating the rest.
const INVISIBLE_PREFIX = /^[\t\r\n\v\f\u00a0\ufeff]/;

function sanitizeText(value: string): string {
  if (FORMULA_PREFIX.test(value) || INVISIBLE_PREFIX.test(value)) return `'${value}`;
  return value;
}

export function csvField(value: CsvValue): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  const text = value == null ? "" : sanitizeText(String(value));
  return `"${text.replaceAll('"', '""')}"`;
}

export function buildCsv(headers: CsvValue[], rows: CsvValue[][]): string {
  return [headers, ...rows].map(row => row.map(csvField).join(",")).join("\n");
}

export function downloadCsv(filename: string, headers: CsvValue[], rows: CsvValue[][]): void {
  const url = URL.createObjectURL(new Blob([buildCsv(headers, rows)], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
