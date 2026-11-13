import type { GoogleApi } from "./api";
import { GoogleError } from "./connection";

const SERVICE = "Google Sheets";
export const MAX_READ_CELLS = 2000;
export const MAX_SCAN_ROWS = 5000;
export const MAX_UPDATE_CELLS = 50;
export const MAX_MATCHES = 50;

type ValueRange = { range?: string; values?: string[][] };

export function quoteSheet(name: string): string {
  return `'${name.replace(/'/g, "''")}'`;
}

const A1 = /^(?:('(?:[^']|'')+'|[A-Za-z0-9_]+)!)?([A-Za-z]{1,3})(\d{1,7})(?::([A-Za-z]{1,3})(\d{1,7}))?$/;

function columnNumber(letters: string): number {
  return letters.toUpperCase().split("").reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0);
}

/** Parses "Sheet!B2:D5" into its sheet and size. Only one rectangular block is allowed. */
export function parseA1(range: string): { sheet: string | null; rows: number; columns: number } {
  const match = A1.exec(range.trim());
  if (!match) throw new GoogleError("invalid_request", `"${range.slice(0, 60)}" is not a cell range like Sheet1!B2:D5.`);
  const [, sheet, c1, r1, c2, r2] = match;
  const rows = r2 ? Number(r2) - Number(r1) + 1 : 1;
  const columns = c2 ? columnNumber(c2) - columnNumber(c1!) + 1 : 1;
  if (rows < 1 || columns < 1) throw new GoogleError("invalid_request", "The range must go from the top-left to the bottom-right cell.");
  return { sheet: sheet ?? null, rows, columns };
}

function cells(values: string[][] | undefined): number {
  return (values ?? []).reduce((total, row) => total + row.length, 0);
}

function rejectFormulas(values: string[][]): void {
  // A formula from untrusted text could fetch or leak data; Jarvis only writes plain values.
  if (values.some((row) => row.some((value) => value.trim().startsWith("=")))) {
    throw new GoogleError("invalid_request", "Jarvis does not write formulas into sheets (values starting with \"=\").");
  }
}

function normalise(values: string[][] | undefined): string[][] {
  // Google drops trailing empty cells; compare without them.
  return (values ?? []).map((row) => {
    const copy = row.map((value) => String(value ?? ""));
    while (copy.length && copy[copy.length - 1] === "") copy.pop();
    return copy;
  });
}

function sameValues(a: string[][] | undefined, b: string[][] | undefined): boolean {
  return JSON.stringify(normalise(a)) === JSON.stringify(normalise(b));
}

function valuesUrl(api: GoogleApi, spreadsheetId: string, range: string, suffix = ""): URL {
  return new URL(`${api.endpoints.sheets}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}${suffix}`);
}

async function getValues(api: GoogleApi, spreadsheetId: string, range: string, signal?: AbortSignal): Promise<ValueRange> {
  const url = valuesUrl(api, spreadsheetId, range);
  url.searchParams.set("valueRenderOption", "FORMATTED_VALUE");
  return api.request<ValueRange>({ url: url.toString(), retryable: true, signal }, SERVICE);
}

/** Lists spreadsheets the connected account can see, newest first. */
export async function listSpreadsheets(api: GoogleApi, input: { nameContains?: string; maxResults: number }, signal?: AbortSignal) {
  const url = new URL(`${api.endpoints.drive}/files`);
  const name = input.nameContains?.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  url.searchParams.set("q", `mimeType='application/vnd.google-apps.spreadsheet' and trashed=false${name ? ` and name contains '${name}'` : ""}`);
  url.searchParams.set("fields", "files(id,name,modifiedTime)");
  url.searchParams.set("orderBy", "modifiedTime desc");
  url.searchParams.set("pageSize", String(Math.min(input.maxResults, 50)));
  const result = await api.request<{ files?: Array<{ id: string; name: string; modifiedTime?: string }> }>({ url: url.toString(), retryable: true, signal }, "Google Drive");
  const spreadsheets = result.files ?? [];
  return { count: spreadsheets.length, spreadsheets };
}

/** Sheet (tab) names and sizes of one spreadsheet. */
export async function spreadsheetInfo(api: GoogleApi, spreadsheetId: string, signal?: AbortSignal) {
  const url = new URL(`${api.endpoints.sheets}/spreadsheets/${encodeURIComponent(spreadsheetId)}`);
  url.searchParams.set("fields", "properties.title,sheets.properties(title,gridProperties(rowCount,columnCount))");
  const result = await api.request<{ properties?: { title?: string }; sheets?: Array<{ properties?: { title?: string; gridProperties?: { rowCount?: number; columnCount?: number } } }> }>({ url: url.toString(), retryable: true, signal }, SERVICE);
  return {
    spreadsheetId,
    title: result.properties?.title ?? "",
    sheets: (result.sheets ?? []).map((sheet) => ({ name: sheet.properties?.title ?? "", rows: sheet.properties?.gridProperties?.rowCount ?? 0, columns: sheet.properties?.gridProperties?.columnCount ?? 0 })),
  };
}

/** Reads a range (at most MAX_READ_CELLS cells). A sheet name alone reads the whole tab. */
export async function readRange(api: GoogleApi, input: { spreadsheetId: string; range: string }, signal?: AbortSignal) {
  const result = await getValues(api, input.spreadsheetId, input.range, signal);
  const values = result.values ?? [];
  if (cells(values) > MAX_READ_CELLS) {
    throw new GoogleError("invalid_request", `That range has more than ${MAX_READ_CELLS} cells. Read a smaller range, or use sheets_find_rows.`);
  }
  return { range: result.range ?? input.range, rows: values.length, values };
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

/** Parses common sheet dates. Day-first (UAE style) for numeric dates; ISO first. */
export function parseSheetDate(value: string): Date | null {
  const text = value.trim();
  let year: number, month: number, day: number;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (match) [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else if ((match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text))) [day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else if ((match = /^(\d{1,2})[\s-]([A-Za-z]{3,9})[\s-,]*(\d{4})$/.exec(text))) [day, month, year] = [Number(match[1]), MONTHS[match[2]!.toLowerCase().slice(0, 3)] ?? 0, Number(match[3])];
  else if ((match = /^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})$/.exec(text))) [month, day, year] = [MONTHS[match[1]!.toLowerCase().slice(0, 3)] ?? 0, Number(match[2]), Number(match[3])];
  else return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date : null;
}

export type FindRowsInput = {
  spreadsheetId: string;
  sheet: string;
  text?: string;
  column?: string;
  dateColumn?: string;
  expiringWithinDays?: number;
  includeExpired?: boolean;
};

/** Finds rows by text and/or by a date column (e.g. labour cards expiring within 30 days). First row = headers. */
export async function findRows(api: GoogleApi, input: FindRowsInput, now: Date = new Date(), signal?: AbortSignal) {
  const result = await getValues(api, input.spreadsheetId, quoteSheet(input.sheet), signal);
  const [headerRow = [], ...rows] = result.values ?? [];
  if (rows.length > MAX_SCAN_ROWS) throw new GoogleError("invalid_request", `That sheet has more than ${MAX_SCAN_ROWS} rows; Jarvis cannot scan it safely.`);
  const headers = headerRow.map((value) => String(value).trim());
  const indexOf = (name: string | undefined) => {
    if (!name) return -1;
    const index = headers.findIndex((header) => header.toLowerCase() === name.trim().toLowerCase());
    if (index < 0) throw new GoogleError("invalid_request", `Column "${name}" was not found. Columns: ${headers.filter(Boolean).join(", ") || "(none)"}.`);
    return index;
  };
  const textColumn = indexOf(input.column);
  const dateColumn = indexOf(input.dateColumn);
  if (input.expiringWithinDays !== undefined && dateColumn < 0) throw new GoogleError("invalid_request", "Name the date column (dateColumn) to check expiry.");

  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const limit = input.expiringWithinDays !== undefined ? new Date(today.getTime() + input.expiringWithinDays * 86_400_000) : null;
  const needle = input.text?.trim().toLowerCase();
  let unreadableDates = 0;
  const matches: Array<{ row: number; values: Record<string, string>; daysLeft?: number }> = [];
  rows.forEach((row, index) => {
    const values = row.map((value) => String(value ?? ""));
    if (needle) {
      const haystack = textColumn >= 0 ? [values[textColumn] ?? ""] : values;
      if (!haystack.some((value) => value.toLowerCase().includes(needle))) return;
    }
    let daysLeft: number | undefined;
    if (limit) {
      const date = parseSheetDate(values[dateColumn] ?? "");
      if (!date) {
        if ((values[dateColumn] ?? "").trim()) unreadableDates += 1;
        return;
      }
      daysLeft = Math.round((date.getTime() - today.getTime()) / 86_400_000);
      if (date > limit || (daysLeft < 0 && !input.includeExpired)) return;
    }
    const record: Record<string, string> = {};
    headers.forEach((header, column) => { record[header || `Column ${column + 1}`] = values[column] ?? ""; });
    matches.push({ row: index + 2, values: record, ...(daysLeft !== undefined ? { daysLeft } : {}) });
  });
  if (limit) matches.sort((a, b) => (a.daysLeft ?? 0) - (b.daysLeft ?? 0));
  return {
    sheet: input.sheet,
    today: today.toISOString().slice(0, 10),
    headers,
    scannedRows: rows.length,
    matchCount: matches.length,
    matches: matches.slice(0, MAX_MATCHES),
    ...(matches.length > MAX_MATCHES ? { note: `Only the first ${MAX_MATCHES} matches are shown.` } : {}),
    ...(unreadableDates ? { unreadableDates, dateFormatNote: "Some dates could not be read (expected e.g. 2026-12-20, 20/12/2026 or 20 Dec 2026) and were skipped." } : {}),
  };
}

/** Updates a small block of cells, then reads it back to verify. Returns the old and new values. */
export async function updateCells(api: GoogleApi, input: { spreadsheetId: string; range: string; values: string[][] }, signal?: AbortSignal) {
  const shape = parseA1(input.range);
  if (!shape.sheet) throw new GoogleError("invalid_request", "Include the sheet name in the range, like Sheet1!B2.");
  if (shape.rows * shape.columns > MAX_UPDATE_CELLS) throw new GoogleError("invalid_request", `Jarvis updates at most ${MAX_UPDATE_CELLS} cells at a time.`);
  if (input.values.length !== shape.rows || input.values.some((row) => row.length !== shape.columns)) {
    throw new GoogleError("invalid_request", `The values must be ${shape.rows} row(s) of ${shape.columns} value(s) to fit ${input.range}.`);
  }
  rejectFormulas(input.values);
  const before = await getValues(api, input.spreadsheetId, input.range, signal);
  const url = valuesUrl(api, input.spreadsheetId, input.range);
  url.searchParams.set("valueInputOption", "USER_ENTERED");
  url.searchParams.set("includeValuesInResponse", "true");
  url.searchParams.set("responseValueRenderOption", "FORMATTED_VALUE");
  const written = await api.request<{ updatedRange?: string; updatedCells?: number; updatedData?: ValueRange }>({
    method: "PUT", url: url.toString(), body: { range: input.range, majorDimension: "ROWS", values: input.values }, retryable: false, signal,
  }, SERVICE);
  const after = await getValues(api, input.spreadsheetId, written.updatedRange ?? input.range, signal);
  const verified = sameValues(after.values, written.updatedData?.values ?? input.values);
  return {
    range: written.updatedRange ?? input.range,
    updatedCells: written.updatedCells ?? 0,
    previous: before.values ?? [],
    current: after.values ?? [],
    verified,
  };
}

/** Appends one row after the last row of a sheet; refuses a duplicate key; reads it back to verify. */
export async function appendRow(api: GoogleApi, input: { spreadsheetId: string; sheet: string; values: string[]; uniqueColumn?: string }, signal?: AbortSignal) {
  rejectFormulas([input.values]);
  const existing = await getValues(api, input.spreadsheetId, quoteSheet(input.sheet), signal);
  const [headerRow = [], ...rows] = existing.values ?? [];
  if (headerRow.length && input.values.length > headerRow.length) {
    throw new GoogleError("invalid_request", `The sheet has ${headerRow.length} columns but ${input.values.length} values were given.`);
  }
  if (input.uniqueColumn) {
    const column = headerRow.findIndex((header) => String(header).trim().toLowerCase() === input.uniqueColumn!.trim().toLowerCase());
    if (column < 0) throw new GoogleError("invalid_request", `Column "${input.uniqueColumn}" was not found.`);
    const key = (input.values[column] ?? "").trim().toLowerCase();
    const duplicate = rows.findIndex((row) => String(row[column] ?? "").trim().toLowerCase() === key);
    if (key && duplicate >= 0) {
      throw new GoogleError("invalid_request", `"${input.values[column]}" already exists in ${input.uniqueColumn} (row ${duplicate + 2}); nothing was added.`);
    }
  }
  const url = valuesUrl(api, input.spreadsheetId, `${quoteSheet(input.sheet)}!A1`, ":append");
  url.searchParams.set("valueInputOption", "USER_ENTERED");
  url.searchParams.set("insertDataOption", "INSERT_ROWS");
  url.searchParams.set("includeValuesInResponse", "true");
  url.searchParams.set("responseValueRenderOption", "FORMATTED_VALUE");
  const written = await api.request<{ updates?: { updatedRange?: string; updatedData?: ValueRange } }>({
    method: "POST", url: url.toString(), body: { majorDimension: "ROWS", values: [input.values] }, retryable: false, signal,
  }, SERVICE);
  const range = written.updates?.updatedRange;
  if (!range) throw new GoogleError("verification_failed", "Google Sheets did not say where the row was added.");
  const after = await getValues(api, input.spreadsheetId, range, signal);
  return { range, current: after.values ?? [], verified: sameValues(after.values, written.updates?.updatedData?.values ?? [input.values]) };
}
