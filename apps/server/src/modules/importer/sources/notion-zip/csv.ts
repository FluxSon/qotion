export type InferredColumnType =
  | "title"
  | "text"
  | "number"
  | "date"
  | "checkbox"
  | "url"
  | "select"
  | "multi_select"
  | "relation";

export interface InferredColumn {
  name: string;
  type: InferredColumnType;
  options: string[];
  note?: string;
}

export interface ParsedCsvDatabase {
  headers: string[];
  rows: string[][];
  columns: InferredColumn[];
  warnings: string[];
}

const NOTION_RELATION_RE = /^.+\s+\((?:https?:\/\/[^\s)]+|[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)$/i;
const DATE_RE = /^(?:[A-Z][a-z]+ \d{1,2}, \d{4}|\d{4}-\d{2}-\d{2})(?:\s+\d{1,2}:\d{2}(?:\s?[AP]M)?)?(?:\s*→.*)?$/;
const NUMBER_RE = /^-?\$?\d{1,3}(?:,\d{3})*(?:\.\d+)?%?$|^-?\d+(?:\.\d+)?$/;
const URL_RE = /^https?:\/\/\S+$/i;

/** RFC-4180 CSV parser handling quoted fields, escaped quotes, embedded newlines, and UTF-8 BOM. */
export function parseCsv(input: string): string[][] {
  const src = input.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i] ?? "";
    if (inQuotes) {
      if (ch === "\"" && src[i + 1] === "\"") {
        field += "\"";
        i += 1;
      } else if (ch === "\"") {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === "\"") inQuotes = true;
    else if (ch === ",") {
      row.push(field.trim());
      field = "";
    } else if (ch === "\n") {
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

function splitMulti(value: string): string[] {
  return value.split(",").map((v) => v.trim()).filter(Boolean);
}

function isBool(v: string): boolean {
  return v === "Yes" || v === "No" || v === "true" || v === "false";
}

function inferOptionType(nonEmpty: readonly string[]): { type: InferredColumnType; options: string[] } | null {
  const hasCommaList = nonEmpty.some((v) => v.includes(",") && splitMulti(v).length > 1);
  if (hasCommaList) {
    const unique = [...new Set(nonEmpty.flatMap(splitMulti))];
    if (unique.length <= 30 && unique.every((o) => o.length <= 40)) {
      return { type: "multi_select", options: unique };
    }
  }
  const distinct = [...new Set(nonEmpty)];
  if (distinct.length <= 15 && distinct.every((o) => o.length <= 40) && (distinct.length < nonEmpty.length || nonEmpty.length <= 4)) {
    return { type: "select", options: distinct };
  }
  return null;
}

function inferType(values: readonly string[], isFirst: boolean): { type: InferredColumnType; options: string[]; note?: string } {
  if (isFirst) return { type: "title", options: [] };
  const nonEmpty = values.map((v) => v.trim()).filter(Boolean);
  if (nonEmpty.length === 0) return { type: "text", options: [] };
  if (nonEmpty.every(isBool)) return { type: "checkbox", options: [] };
  if (nonEmpty.every((v) => URL_RE.test(v))) return { type: "url", options: [] };
  if (nonEmpty.every((v) => NUMBER_RE.test(v))) return { type: "number", options: [] };
  if (nonEmpty.every((v) => DATE_RE.test(v))) return { type: "date", options: [] };
  if (nonEmpty.every((v) => splitMulti(v).every((item) => NOTION_RELATION_RE.test(item)))) {
    return { type: "relation", options: [], note: "Imported as text links (Notion CSV exports flatten relation IDs)" };
  }
  return inferOptionType(nonEmpty) ?? { type: "text", options: [] };
}

/** Parses a Notion-exported CSV table and infers Qotion property types. */
export function parseCsvDatabase(name: string, csvText: string): ParsedCsvDatabase {
  const table = parseCsv(csvText);
  const headers = table[0] ?? [];
  const rows = table.slice(1);
  const warnings: string[] = [];
  const columns: InferredColumn[] = headers.map((header, idx) => {
    const values = rows.map((r) => r[idx] ?? "");
    const inferred = inferType(values, idx === 0);
    if (inferred.type === "relation") {
      warnings.push(`Database "${name}" column "${header}" contains Notion relation references; CSV exports flatten target schemas so values are kept as text.`);
    }
    return { name: header || `Column ${idx + 1}`, ...inferred };
  });
  return { headers, rows, columns, warnings };
}
