import type { ImportPreviewNode, ImportPreviewResponse, OptionColor } from "@tn/core/contracts";
import type { BlockSpec, DatabaseSpec, PageSpec, PropertySpec, RowSpec, TemplateSpec } from "../../../content/index.ts";
import { parseCsvDatabase, type InferredColumn, type ParsedCsvDatabase } from "./csv.ts";
import type { ZipEntry } from "./zip-reader.ts";

export interface ParsedPageNode {
  title: string;
  markdown: string;
  children: ParsedPageNode[];
  databases: ParsedDatabaseNode[];
  assets: string[];
}

export interface ParsedDatabaseNode {
  title: string;
  csv: ParsedCsvDatabase;
}

export interface ParsedNotionExport {
  title: string;
  root: ParsedPageNode;
  assetsByPath: Map<string, ZipEntry>;
  warnings: string[];
  preview: ImportPreviewResponse;
}

const NOTION_SUFFIX_RE = /\s+[0-9a-f]{32}$/i;
const ALL_SUFFIX_RE = /\s+[0-9a-f]{32}(?=_all)?$/i;
const IMAGE_REF_RE = /!\[[^\]]*\]\(([^)\s]+)\)/g;
const OPTION_COLORS: readonly OptionColor[] = ["blue", "green", "yellow", "orange", "purple", "pink", "red", "brown", "gray"];

function cleanSegment(raw: string): string {
  return raw.replace(/\.(md|csv)$/i, "").replace(ALL_SUFFIX_RE, "").replace(NOTION_SUFFIX_RE, "").trim() || "Untitled";
}

function keySlug(raw: string, fallback: string): string {
  const slug = raw.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return slug || fallback;
}

function safeDecode(uri: string): string {
  try {
    return decodeURIComponent(uri);
  } catch {
    return uri;
  }
}

function findLocalAssets(markdown: string, mdPath: string, assetsByPath: Map<string, ZipEntry>): string[] {
  const dir = mdPath.includes("/") ? mdPath.slice(0, mdPath.lastIndexOf("/") + 1) : "";
  const found: string[] = [];
  for (const match of markdown.matchAll(IMAGE_REF_RE)) {
    const ref = match[1] ?? "";
    if (/^https?:\/\//i.test(ref) || ref.startsWith("data:")) continue;
    const decoded = safeDecode(ref).replace(/^\.\//, "");
    const candidate = `${dir}${decoded}`;
    if (assetsByPath.has(candidate)) found.push(candidate);
    else if (assetsByPath.has(decoded)) found.push(decoded);
  }
  return [...new Set(found)];
}

function isAssetEntry(entryPath: string): boolean {
  return !/\.(md|csv)$/i.test(entryPath);
}

function attachToParent(rootMap: Map<string, ParsedPageNode>, parentDir: string, node: ParsedPageNode): boolean {
  const parent = rootMap.get(parentDir);
  if (!parent) return false;
  parent.children.push(node);
  return true;
}

function parentFolderOf(entryPath: string): string {
  const slash = entryPath.lastIndexOf("/");
  return slash === -1 ? "" : entryPath.slice(0, slash);
}

function buildPageHierarchy(mdEntries: readonly ZipEntry[], assetsByPath: Map<string, ZipEntry>) {
  const sorted = [...mdEntries].sort((a, b) => a.path.split("/").length - b.path.split("/").length || a.path.localeCompare(b.path));
  const dirToNode = new Map<string, ParsedPageNode>();
  const topPages: ParsedPageNode[] = [];
  for (const entry of sorted) {
    const markdown = entry.data.toString("utf8");
    const base = entry.path.slice(entry.path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
    const node: ParsedPageNode = { title: cleanSegment(base), markdown, children: [], databases: [], assets: findLocalAssets(markdown, entry.path, assetsByPath) };
    const parentDir = parentFolderOf(entry.path);
    dirToNode.set(parentDir ? `${parentDir}/${base}` : base, node);
    if (!attachToParent(dirToNode, parentDir, node)) topPages.push(node);
  }
  return { dirToNode, topPages };
}

function attachDatabases(csvEntries: readonly ZipEntry[], dirToNode: Map<string, ParsedPageNode>) {
  const warnings: string[] = [];
  const orphanDatabases: ParsedDatabaseNode[] = [];
  const sorted = [...csvEntries].sort((a, b) => a.path.localeCompare(b.path));
  for (const entry of sorted) {
    const base = entry.path.slice(entry.path.lastIndexOf("/") + 1).replace(/\.csv$/i, "");
    if (base.toLowerCase().endsWith("_all") && sorted.some((c) => c.path === entry.path.replace(/_all\.csv$/i, ".csv"))) continue;
    const title = cleanSegment(base);
    const csv = parseCsvDatabase(title, entry.data.toString("utf8"));
    warnings.push(...csv.warnings);
    const parent = dirToNode.get(parentFolderOf(entry.path));
    if (parent) parent.databases.push({ title, csv });
    else orphanDatabases.push({ title, csv });
  }
  return { warnings, orphanDatabases };
}

/** Reconstructs a nested Notion page/database tree from safely extracted ZIP entries. */
export function parseNotionZipEntries(entries: readonly ZipEntry[], stagingId?: string): ParsedNotionExport {
  const assetsByPath = new Map<string, ZipEntry>();
  const mdEntries: ZipEntry[] = [];
  const csvEntries: ZipEntry[] = [];
  for (const entry of entries) {
    const lower = entry.path.toLowerCase();
    if (lower.endsWith(".md")) mdEntries.push(entry);
    else if (lower.endsWith(".csv")) csvEntries.push(entry);
    else if (isAssetEntry(entry.path)) assetsByPath.set(entry.path, entry);
  }
  const { dirToNode, topPages } = buildPageHierarchy(mdEntries, assetsByPath);
  const { warnings, orphanDatabases } = attachDatabases(csvEntries, dirToNode);
  const root: ParsedPageNode =
    topPages.length === 1 && orphanDatabases.length === 0 && topPages[0]
      ? topPages[0]
      : { title: topPages[0]?.title ?? orphanDatabases[0]?.title ?? "Notion Import", markdown: "", children: topPages, databases: orphanDatabases, assets: [] };
  const uniqueWarnings = [...new Set(warnings)];
  return { title: root.title, root, assetsByPath, warnings: uniqueWarnings, preview: buildPreview(root, { source: "zip", warnings: uniqueWarnings, stagingId }) };
}

function countTree(node: ParsedPageNode): { pages: number; databases: number; assets: number } {
  const childTotals = node.children.reduce(
    (acc, child) => {
      const sub = countTree(child);
      return { pages: acc.pages + sub.pages, databases: acc.databases + sub.databases, assets: acc.assets + sub.assets };
    },
    { pages: 0, databases: 0, assets: 0 },
  );
  return {
    pages: 1 + childTotals.pages,
    databases: node.databases.length + childTotals.databases,
    assets: node.assets.length + childTotals.assets,
  };
}

function toPreviewNode(node: ParsedPageNode): ImportPreviewNode {
  return {
    title: node.title,
    kind: "page",
    assetCount: node.assets.length,
    children: [
      ...node.databases.map((db): ImportPreviewNode => ({
        title: db.title,
        kind: "database",
        rowCount: db.csv.rows.length,
        properties: db.csv.columns.map((c) => ({ name: c.name, type: c.type, ...(c.note ? { note: c.note } : {}) })),
        children: [],
      })),
      ...node.children.map(toPreviewNode),
    ],
  };
}

export function buildPreview(
  root: ParsedPageNode,
  opts: { source: "zip" | "notion-api"; warnings: string[]; stagingId?: string | undefined },
): ImportPreviewResponse {
  const counts = countTree(root);
  return {
    source: opts.source,
    title: root.title.slice(0, 300),
    ...(opts.stagingId ? { stagingId: opts.stagingId } : {}),
    root: toPreviewNode(root),
    pageCount: counts.pages,
    databaseCount: counts.databases,
    assetCount: counts.assets,
    warnings: opts.warnings,
  };
}

function listOrQuoteBlock(line: string): BlockSpec | null {
  if (/^[-*]\s+/.test(line)) return { type: "bulletListItem", text: line.replace(/^[-*]\s+/, "") };
  if (/^\d+\.\s+/.test(line)) return { type: "numberedListItem", text: line.replace(/^\d+\.\s+/, "") };
  if (/^>\s?/.test(line)) return { type: "quote", text: line.replace(/^>\s?/, "") };
  return null;
}

function headingOrTodoBlock(line: string): BlockSpec | null {
  const h = line.match(/^(#{1,3})\s+(.*)$/);
  if (h) return { type: "heading", level: h[1]?.length === 1 ? 1 : h[1]?.length === 2 ? 2 : 3, text: h[2] ?? "" };
  const todo = line.match(/^[-*]\s+\[( |x|X)\]\s*(.*)$/);
  return todo ? { type: "checkListItem", checked: (todo[1] ?? "").toLowerCase() === "x", text: todo[2] ?? "" } : null;
}

function lineToBlockSpec(line: string): BlockSpec | null {
  const first = headingOrTodoBlock(line) ?? listOrQuoteBlock(line);
  if (first) return first;
  if (/^(---|\*\*\*)$/.test(line)) return { type: "divider" };
  return /^!\[[^\]]*\]\([^)]+\)$/.test(line) ? null : { type: "paragraph", text: line };
}

function markdownToBlockSpecs(md: string): BlockSpec[] {
  return md.replace(/\r\n/g, "\n").split("\n").map((r) => r.trim()).filter(Boolean).flatMap((line) => lineToBlockSpec(line) ?? []);
}

function colToPropertySpec(col: InferredColumn, idx: number, usedKeys: Set<string>): PropertySpec {
  const baseKey = keySlug(col.name, `col-${idx}`);
  const key = usedKeys.has(baseKey) ? `${baseKey}-${idx}` : baseKey;
  usedKeys.add(key);
  const name = col.name.slice(0, 100) || `Column ${idx + 1}`;
  if (col.type === "title") return { key, name, type: "title" };
  if (col.type === "number") return { key, name, type: "number" };
  if (col.type === "checkbox") return { key, name, type: "checkbox" };
  if (col.type === "url") return { key, name, type: "url" };
  if (col.type === "date") return { key, name, type: "date" };
  if (col.type === "select" || col.type === "multi_select") {
    const options = col.options.slice(0, 30).map((optName, i) => [optName.slice(0, 80), OPTION_COLORS[i % OPTION_COLORS.length] ?? "gray"] as const);
    return { key, name, type: col.type, options };
  }
  return { key, name, type: "text" };
}

function parseNumberOrDate(prop: PropertySpec, raw: string): number | { day: number } | undefined {
  if (prop.type === "number") {
    const n = Number(raw.replace(/[$,%\s,]/g, ""));
    return Number.isFinite(n) ? n : undefined;
  }
  const ms = Date.parse(raw.split("→")[0]?.trim() ?? "");
  return Number.isFinite(ms) ? { day: Math.round((ms - Date.now()) / 86_400_000) } : undefined;
}

function parseRowSpecValue(prop: PropertySpec, raw: string): string | number | boolean | readonly string[] | { day: number } | undefined {
  if (prop.type === "checkbox") return raw === "Yes" || raw === "true";
  if (prop.type === "number" || prop.type === "date") return parseNumberOrDate(prop, raw);
  if (prop.type === "multi_select") return raw.split(",").map((v) => v.trim()).filter(Boolean);
  if (prop.type === "text" || prop.type === "select" || prop.type === "url") return raw;
  return undefined;
}

function toDatabaseSpec(db: ParsedDatabaseNode, idx: number): DatabaseSpec {
  const dbKey = `${keySlug(db.title, "db")}-${idx}`;
  const usedKeys = new Set<string>();
  const properties = db.csv.columns.map((col, cIdx) => colToPropertySpec(col, cIdx, usedKeys));
  const titleProp = properties[0] ?? { key: "title", name: "Name", type: "title" as const };
  const rows: RowSpec[] = db.csv.rows.slice(0, 50).map((row) => {
    const values: Record<string, string | number | boolean | readonly string[] | { day: number }> = {};
    properties.forEach((prop, cIdx) => {
      if (cIdx === 0) return;
      const raw = (row[cIdx] ?? "").trim();
      if (!raw) return;
      const val = parseRowSpecValue(prop, raw);
      if (val !== undefined) values[prop.key] = val;
    });
    return { title: (row[0] ?? "").trim().slice(0, 200) || "Untitled", values };
  });
  return {
    key: dbKey,
    title: db.title.slice(0, 200) || "Database",
    icon: "🗂️",
    properties: properties.length > 0 ? properties : [titleProp],
    views: [{ name: "Table", type: "table", show: (properties.length > 0 ? properties : [titleProp]).map((p) => p.key) }],
    rows,
  };
}

function toPageSpec(node: ParsedPageNode, counter: { db: number }): PageSpec {
  const databases = node.databases.map((db) => toDatabaseSpec(db, counter.db++));
  const children = node.children.map((child) => toPageSpec(child, counter));
  const blocks: BlockSpec[] = [
    ...markdownToBlockSpecs(node.markdown),
    ...databases.map((db): BlockSpec => ({ type: "database", key: db.key })),
    ...children.map((c): BlockSpec => ({ type: "page", title: c.title })),
  ];
  return {
    title: node.title.slice(0, 200) || "Untitled",
    icon: "📄",
    blocks,
    ...(databases.length > 0 ? { databases } : {}),
    ...(children.length > 0 ? { children } : {}),
  };
}

/** Converts a parsed Notion export into a Qotion `TemplateSpec` saved in `workspace_templates`. */
export function parsedExportToTemplateSpec(
  parsed: ParsedNotionExport,
  opts: { id: string; title?: string; description?: string },
): TemplateSpec {
  const page = toPageSpec(parsed.root, { db: 0 });
  return {
    id: opts.id,
    version: 1,
    description: (opts.description ?? `Imported from Notion (${parsed.preview.pageCount} pages, ${parsed.preview.databaseCount} databases)`).slice(0, 2_000),
    category: "Custom",
    page: { ...page, title: (opts.title ?? page.title).slice(0, 200), cover: "mist" },
  };
}
