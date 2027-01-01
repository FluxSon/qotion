import {
  type CollectionId,
  type OptionColor,
  type PageId,
  type PropertyId,
  type TeamId,
  type ViewId,
} from "@tn/core/contracts";
import type { ServiceCtx } from "../../../db/ctx.ts";
import type { CollectionService, PropertyService, RowService } from "../../content/index.ts";
import type { FileIngest } from "../../files/index.ts";
import type { InferredColumn } from "../sources/notion-zip/csv.ts";
import type { ParsedDatabaseNode, ParsedNotionExport, ParsedPageNode } from "../sources/notion-zip/parse-export.ts";

export interface ExecZipDeps {
  newId: () => string;
  content: { collections: CollectionService; properties: PropertyService; rows: RowService };
  files: FileIngest;
}

export interface IngestedAsset {
  url: string;
  caption: string;
  isInlineImage: boolean;
}

const OPTION_COLORS: readonly OptionColor[] = ["blue", "green", "yellow", "orange", "purple", "pink", "red", "brown", "gray"];
const MIME_BY_EXT: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  pdf: "application/pdf",
};

function sanitizeFilename(rawPath: string): string {
  const base = rawPath.slice(rawPath.lastIndexOf("/") + 1);
  return base.replace(/[^\w.\-() ]+/g, "_").slice(0, 120) || "asset";
}

function contentTypeOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  const ext = dot === -1 ? "" : filename.slice(dot + 1).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

/** Ingests local assets referenced by a Notion export page into Qotion's file store. */
export async function ingestPageAssets(
  deps: ExecZipDeps,
  ctx: ServiceCtx,
  o: { node: ParsedPageNode; pageId: PageId; parsed: ParsedNotionExport; createdFileIds: string[] },
): Promise<Map<string, IngestedAsset>> {
  const ingested = new Map<string, IngestedAsset>();
  for (const assetPath of o.node.assets) {
    const entry = o.parsed.assetsByPath.get(assetPath);
    if (!entry) continue;
    const name = sanitizeFilename(assetPath);
    const contentType = contentTypeOf(name);
    try {
      const uploaded = await deps.files.ingest(
        { ...ctx, clientMutationId: deps.newId() },
        { originPageId: o.pageId, name, contentType, bytes: entry.data },
      );
      o.createdFileIds.push(uploaded.fileId);
      const isInlineImage = contentType.startsWith("image/") && contentType !== "image/svg+xml";
      ingested.set(assetPath, { url: uploaded.url, caption: name, isInlineImage });
    } catch {
      // Skip unsupported or rejected assets without failing the whole page import.
    }
  }
  return ingested;
}

function optionList(names: readonly string[], newId: () => string) {
  return names.slice(0, 30).map((name, i) => ({
    id: newId(),
    name: name.slice(0, 80),
    color: OPTION_COLORS[i % OPTION_COLORS.length] ?? "gray",
  }));
}

async function createPropertyForColumn(
  deps: ExecZipDeps,
  ctx: ServiceCtx,
  target: { collectionId: CollectionId; col: InferredColumn },
): Promise<{ id: PropertyId; col: InferredColumn; optionIds: Map<string, string> } | null> {
  const { collectionId, col } = target;
  const name = col.name.slice(0, 100) || "Column";
  const optionIds = new Map<string, string>();
  const baseCtx = { ...ctx, clientMutationId: deps.newId() };

  if (col.type === "select" || col.type === "multi_select") {
    const opts = optionList(col.options, deps.newId);
    for (const o of opts) optionIds.set(o.name, o.id);
    const res = await deps.content.properties.create(baseCtx, {
      collectionId,
      name,
      type: col.type,
      config: { options: opts },
    });
    return { id: res.property.def.id, col, optionIds };
  }

  const mappedType = col.type === "relation" ? "text" : col.type;
  if (mappedType === "title") return null;
  const res = await deps.content.properties.create(baseCtx, {
    collectionId,
    name,
    type: mappedType,
    config: {},
  });
  return { id: res.property.def.id, col, optionIds };
}

function parseMultiSelectIds(raw: string, optionIds: Map<string, string>): string[] | undefined {
  const ids = raw.split(",").map((s) => optionIds.get(s.trim())).filter((v): v is string => v !== undefined);
  return ids.length > 0 ? ids : undefined;
}

function rowValueFor(prop: { col: InferredColumn; optionIds: Map<string, string> }, raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  switch (prop.col.type) {
    case "checkbox": return trimmed === "Yes" || trimmed === "true";
    case "number": {
      const n = Number(trimmed.replace(/[$,%\s,]/g, ""));
      return Number.isFinite(n) ? n : undefined;
    }
    case "select": return prop.optionIds.get(trimmed);
    case "multi_select": return parseMultiSelectIds(trimmed, prop.optionIds);
    case "date": {
      const parsed = Date.parse(trimmed.split("→")[0]?.trim() ?? "");
      return Number.isFinite(parsed) ? { start: new Date(parsed).toISOString().slice(0, 10) } : undefined;
    }
    default: return trimmed;
  }
}

async function createCsvProps(
  deps: ExecZipDeps,
  ctx: ServiceCtx,
  target: { collectionId: CollectionId; columns: readonly InferredColumn[] },
): Promise<Array<{ id: PropertyId; idx: number; col: InferredColumn; optionIds: Map<string, string> }>> {
  const propDefs: Array<{ id: PropertyId; idx: number; col: InferredColumn; optionIds: Map<string, string> }> = [];
  for (let idx = 1; idx < target.columns.length; idx++) {
    const col = target.columns[idx];
    if (!col) continue;
    try {
      const createdProp = await createPropertyForColumn(deps, ctx, { collectionId: target.collectionId, col });
      if (createdProp) propDefs.push({ ...createdProp, idx });
    } catch {
      // Skip columns rejected by schema validation.
    }
  }
  return propDefs;
}

async function createCsvRows(
  deps: ExecZipDeps,
  ctx: ServiceCtx,
  target: {
    collectionId: CollectionId;
    titlePropId: PropertyId | undefined;
    propDefs: readonly { id: PropertyId; idx: number; col: InferredColumn; optionIds: Map<string, string> }[];
    rows: readonly string[][];
  },
): Promise<void> {
  for (const row of target.rows.slice(0, 200)) {
    const props: Record<string, unknown> = {};
    if (target.titlePropId !== undefined) props[target.titlePropId] = [{ text: ((row[0] ?? "").trim() || "Untitled").slice(0, 200) }];
    for (const prop of target.propDefs) {
      const val = rowValueFor(prop, row[prop.idx] ?? "");
      if (val !== undefined) props[prop.id] = val;
    }
    try {
      await deps.content.rows.create({ ...ctx, clientMutationId: deps.newId() }, { collectionId: target.collectionId, props });
    } catch {
      // Continue importing remaining rows if one row has an invalid value.
    }
  }
}

/** Creates a Qotion inline database (collection + inferred properties + rows) under a parent page. */
export async function createCsvDatabase(
  deps: ExecZipDeps,
  ctx: ServiceCtx,
  o: {
    dbNode: ParsedDatabaseNode;
    teamId: TeamId;
    parentPageId: PageId;
    createdCollectionIds: string[];
  },
): Promise<{ collectionId: CollectionId; viewId: ViewId | null }> {
  const created = await deps.content.collections.create(
    { ...ctx, clientMutationId: deps.newId() },
    { parent: { type: "page", pageId: o.parentPageId }, inline: true, title: o.dbNode.title.slice(0, 200) || "Database" },
  );
  const collectionId = created.collection.id;
  const viewId = created.views[0]?.config.id ?? null;
  const titlePropId = created.properties.find((p) => p.def.type === "title")?.def.id;
  o.createdCollectionIds.push(collectionId);
  const propDefs = await createCsvProps(deps, ctx, { collectionId, columns: o.dbNode.csv.columns });
  await createCsvRows(deps, ctx, { collectionId, titlePropId, propDefs, rows: o.dbNode.csv.rows });
  return { collectionId, viewId };
}
