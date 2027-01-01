import { Readable } from "node:stream";
import { z } from "zod";
import {
  IMPORT_ZIP_MAX_BYTES,
  ImportBatchId,
  ImportBlock,
  ImportPreviewResponse,
  PageId,
  PageTemplateId,
  WorkspaceId,
  type DocBlock,
  type ImportBatchStatusResponse,
  type NotionTemplateImportPayload,
  type StartTemplateImportBody,
  type StartTemplateImportResponse,
  type TeamId,
  type UndoImportResponse,
  type UserId,
} from "@tn/core/contracts";
import type { Db } from "../../../db/client.ts";
import { subjectOf, type ActorCtx, type ServiceCtx } from "../../../db/ctx.ts";
import { withWrite, type WriteDeps } from "../../../db/withWrite.ts";
import { AppError } from "../../../errors.ts";
import type { BlobStore } from "../../../infra/blob/port.ts";
import type { Fetch } from "../../../infra/fetch/port.ts";
import type { CollectionService, DocWriter, PageService, PageTemplateService, PropertyService, RowService, ViewService } from "../../content/index.ts";
import type { FileIngest } from "../../files/index.ts";
import { op, type WorkspaceAccess } from "../../workspaces/index.ts";
import { loadNotionApiPageTree, type ApiPageTreeResult } from "../sources/notion-api/page-tree.ts";
import { parsedExportToTemplateSpec, parseNotionZipEntries, type ParsedNotionExport, type ParsedPageNode } from "../sources/notion-zip/parse-export.ts";
import { readSafeZip } from "../sources/notion-zip/zip-reader.ts";
import { createCsvDatabase, ingestPageAssets } from "./exec-zip.ts";
import { apiTreeToTemplateSpec, importBlocksToDocBlocks, markdownToDocBlocksWithAssets } from "./helpers.ts";
import { findImportBatch, insertImportBatch, updateImportBatch, type ImportBatchRow } from "./repo.ts";

export interface TemplateImportDeps {
  db: Db;
  write: WriteDeps;
  blob: BlobStore;
  fetch: Fetch;
  access: WorkspaceAccess;
  secret: string;
  notionApiBase: string;
  newId: () => string;
  now: () => Date;
  content: {
    pages: PageService;
    docs: DocWriter;
    collections: CollectionService;
    properties: PropertyService;
    rows: RowService;
    views: ViewService;
    pageTemplates: PageTemplateService;
  };
  files: FileIngest;
}

const stagingKey = (workspaceId: string, stagingId: string): string => `${workspaceId}/${stagingId}/upload`;

function assertSafeStagingId(stagingId: string): void {
  if (!/^[0-9a-f-]{36}$/i.test(stagingId)) throw new AppError("VALIDATION_FAILED", "Invalid stagingId");
}

function toBufferChunk(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk);
  return Buffer.from(String(chunk));
}

async function readStreamBounded(stream: Readable, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = toBufferChunk(chunk);
    total += buf.length;
    if (total > maxBytes) throw new AppError("PAYLOAD_TOO_LARGE", "Uploaded payload exceeds the 50 MB limit");
    chunks.push(buf);
  }
  if (total === 0) throw new AppError("VALIDATION_FAILED", "Uploaded archive is empty");
  return Buffer.concat(chunks);
}

async function readBlobBuffer(blob: BlobStore, key: string): Promise<Buffer> {
  const got = await blob.get(key);
  if (!got) throw new AppError("NOT_FOUND", "Staged upload expired or was not found");
  return readStreamBounded(got.stream, IMPORT_ZIP_MAX_BYTES);
}

const countPages = (node: ParsedPageNode): number => 1 + node.children.reduce((acc, c) => acc + countPages(c), 0);

function toStatusResponse(row: ImportBatchRow): ImportBatchStatusResponse {
  return {
    batchId: ImportBatchId.parse(row.id),
    workspaceId: WorkspaceId.parse(row.workspaceId),
    source: row.source, mode: row.mode, status: row.status, progress: row.progress,
    rootPageId: row.rootPageId ? PageId.parse(row.rootPageId) : null,
    templateId: row.templateId ? PageTemplateId.parse(row.templateId) : null,
    report: row.report, error: row.error,
    createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
  };
}

const makeActorCtx = (deps: TemplateImportDeps, userId: UserId): ActorCtx => ({
  actor: { kind: "user", userId }, accountIndex: null, sessionId: null,
  requestId: deps.newId(), clientMutationId: deps.newId(), now: deps.now(),
});

type PageTreeState = {
  parsed: ParsedNotionExport;
  teamId: TeamId;
  parentPageId: PageId | null;
  createdPageIds: string[];
  createdCollectionIds: string[];
  createdFileIds: string[];
  pagesDone: number;
  total: number;
  batchId: string;
};

async function createPageTree(deps: TemplateImportDeps, ctx: ServiceCtx, target: { node: ParsedPageNode; state: PageTreeState }): Promise<PageId> {
  const { node, state } = target;
  const created = await deps.content.pages.create({ ...ctx, clientMutationId: deps.newId() }, { teamId: state.teamId, parentPageId: state.parentPageId, afterId: null, title: node.title.slice(0, 200) || "Untitled" });
  const pageId = created.page.id;
  state.createdPageIds.push(pageId);
  state.pagesDone += 1;

  // Create inline databases BEFORE writing the parent page doc so databaseView blocks claim them immediately.
  const dbViewBlocks: DocBlock[] = [];
  for (const dbNode of node.databases) {
    const db = await createCsvDatabase(deps, ctx, { dbNode, teamId: state.teamId, parentPageId: pageId, createdCollectionIds: state.createdCollectionIds });
    if (db.viewId !== null) dbViewBlocks.push({ id: deps.newId(), type: "databaseView", props: { databaseId: db.collectionId, viewId: db.viewId }, children: [] });
  }

  const ingested = await ingestPageAssets(deps, ctx, { node, pageId, parsed: state.parsed, createdFileIds: state.createdFileIds });
  const textBlocks = node.markdown.trim() ? markdownToDocBlocksWithAssets(node.markdown, ingested, deps.newId) : [];
  const allBlocks = [...textBlocks, ...dbViewBlocks];
  if (allBlocks.length > 0) {
    await deps.content.docs.createFromBlocks({ ...ctx, clientMutationId: deps.newId() }, { pageId, blocks: allBlocks, onlyIfBlank: "replace" });
  }

  await updateImportBatch(deps.db, state.batchId, {
    createdPageIds: state.createdPageIds, createdCollectionIds: state.createdCollectionIds, createdFileIds: state.createdFileIds,
    progress: { phase: "pages", done: state.pagesDone, total: state.total },
  });

  for (const child of node.children) await createPageTree(deps, ctx, { node: child, state: { ...state, parentPageId: pageId } });
  return pageId;
}

async function runZipJob(deps: TemplateImportDeps, ctx: ServiceCtx, o: { row: ImportBatchRow; payload: NotionTemplateImportPayload; createdPageIds: string[] }) {
  if (!o.row.stagingBlobKey) throw new AppError("NOT_FOUND", "Missing staged ZIP archive");
  const parsed = parseNotionZipEntries(readSafeZip(await readBlobBuffer(deps.blob, o.row.stagingBlobKey)));
  if (o.row.mode === "template") {
    const spec = parsedExportToTemplateSpec(parsed, {
      id: `wt-${deps.newId().replace(/-/g, "").slice(0, 20)}`,
      ...(o.payload.templateTitle ? { title: o.payload.templateTitle } : {}),
      ...(o.payload.templateDescription ? { description: o.payload.templateDescription } : {}),
    });
    await deps.content.pageTemplates.createCustom(ctx, { spec });
    await updateImportBatch(deps.db, o.row.id, { status: "completed", templateId: spec.id, progress: { phase: "done", done: 1, total: 1 }, completedAt: deps.now() });
    return;
  }
  if (!o.payload.teamId) throw new AppError("VALIDATION_FAILED", "Missing target teamId");
  const state: PageTreeState = { parsed, teamId: o.payload.teamId, parentPageId: o.payload.parentPageId ?? null, createdPageIds: o.createdPageIds, createdCollectionIds: [], createdFileIds: [], pagesDone: 0, total: countPages(parsed.root), batchId: o.row.id };
  const rootPageId = await createPageTree(deps, ctx, { node: parsed.root, state });
  await updateImportBatch(deps.db, o.row.id, { status: "completed", rootPageId, createdPageIds: state.createdPageIds, createdCollectionIds: state.createdCollectionIds, createdFileIds: state.createdFileIds, progress: { phase: "done", done: state.pagesDone, total: state.total }, completedAt: deps.now() });
}

const StoredApiTree = z.object({
  notionId: z.string(),
  title: z.string(),
  icon: z.string().nullable(),
  blocks: z.array(ImportBlock),
  preview: ImportPreviewResponse,
});

async function runApiJob(deps: TemplateImportDeps, ctx: ServiceCtx, o: { row: ImportBatchRow; payload: NotionTemplateImportPayload; createdPageIds: string[] }) {
  if (!o.row.stagingBlobKey) throw new AppError("NOT_FOUND", "Missing staged Notion API payload");
  const raw: ApiPageTreeResult = StoredApiTree.parse(JSON.parse((await readBlobBuffer(deps.blob, o.row.stagingBlobKey)).toString("utf8")));
  if (o.row.mode === "template") {
    const spec = apiTreeToTemplateSpec(raw, {
      id: `wt-${deps.newId().replace(/-/g, "").slice(0, 20)}`,
      ...(o.payload.templateTitle ? { title: o.payload.templateTitle } : {}),
      ...(o.payload.templateDescription ? { description: o.payload.templateDescription } : {}),
    });
    await deps.content.pageTemplates.createCustom(ctx, { spec });
    await updateImportBatch(deps.db, o.row.id, { status: "completed", templateId: spec.id, progress: { phase: "done", done: 1, total: 1 }, completedAt: deps.now() });
    return;
  }
  if (!o.payload.teamId) throw new AppError("VALIDATION_FAILED", "Missing target teamId");
  const created = await deps.content.pages.create({ ...ctx, clientMutationId: deps.newId() }, { teamId: o.payload.teamId, parentPageId: o.payload.parentPageId ?? null, afterId: null, title: raw.title.slice(0, 200) || "Untitled" });
  o.createdPageIds.push(created.page.id);
  if (raw.blocks.length > 0) await deps.content.docs.createFromBlocks({ ...ctx, clientMutationId: deps.newId() }, { pageId: created.page.id, blocks: importBlocksToDocBlocks(raw.blocks, deps.newId), onlyIfBlank: "replace" });
  await updateImportBatch(deps.db, o.row.id, { status: "completed", rootPageId: created.page.id, createdPageIds: o.createdPageIds, progress: { phase: "done", done: 1, total: 1 }, completedAt: deps.now() });
}

async function rollbackPartialPages(deps: TemplateImportDeps, ctx: ServiceCtx, pageIds: readonly string[]): Promise<void> {
  if (!pageIds[0]) return;
  await deps.content.pages.trash({ ...ctx, clientMutationId: deps.newId() }, { pageId: PageId.parse(pageIds[0]) }).catch(() => undefined);
}

function makeStartOp(deps: TemplateImportDeps) {
  return op<StartTemplateImportBody, StartTemplateImportResponse>("workspace.update", (ctx) => deps.access.accessFacts(subjectOf(ctx)), async (ctx, body) => {
    if (ctx.actor.kind !== "user") throw new AppError("FORBIDDEN");
    const actorUserId = ctx.actor.userId;
    const batchId = ImportBatchId.parse(deps.newId());
    let blobKey: string | null = null;
    if (body.source === "zip") {
      assertSafeStagingId(body.stagingId ?? "");
      blobKey = stagingKey(ctx.workspaceId, body.stagingId ?? "");
    } else if (body.url && body.token) {
      // Fetch in-memory here so the one-time token is NEVER persisted in Postgres / pg-boss.
      const tree = await loadNotionApiPageTree({ fetch: deps.fetch, token: body.token, apiBase: `${deps.notionApiBase}/v1`, url: body.url });
      const buf = Buffer.from(JSON.stringify(tree), "utf8");
      blobKey = stagingKey(ctx.workspaceId, batchId);
      await deps.blob.put(blobKey, Readable.from(buf), { contentType: "application/json", contentLength: buf.length });
    }
    const payload: NotionTemplateImportPayload = {
      v: 1, batchId, workspaceId: ctx.workspaceId, actorUserId,
      teamId: body.teamId ?? null, parentPageId: body.parentPageId ?? null,
      ...(body.templateTitle ? { templateTitle: body.templateTitle } : {}),
      ...(body.templateDescription ? { templateDescription: body.templateDescription } : {}),
    };
    await withWrite(deps.write, ctx, {
      intent: { verb: "workspace.changed", targetType: "workspace", targetId: ctx.workspaceId },
      run: async (_tx, s) => {
        await insertImportBatch({ orm: s.tx.orm }, { id: batchId, workspaceId: ctx.workspaceId, teamId: body.teamId ?? null, createdBy: actorUserId, source: body.source, mode: body.mode, stagingBlobKey: blobKey });
        await deps.write.jobs.enqueue(s.tx, "notion-template-import", payload, { singletonKey: batchId });
        return { result: null, activity: null };
      },
      replay: async () => null,
    });
    return { batchId, status: "pending" };
  });
}

async function performUndo(deps: TemplateImportDeps, ctx: ServiceCtx, row: ImportBatchRow): Promise<{ trashedPages: number; deletedTemplate: boolean }> {
  if (row.mode === "pages" && row.rootPageId) {
    try { await deps.content.pages.trash(ctx, { pageId: PageId.parse(row.rootPageId) }); return { trashedPages: row.createdPageIds.length || 1, deletedTemplate: false }; }
    catch (err) { if (!(err instanceof AppError && err.code === "PAGE_TRASHED")) throw err; return { trashedPages: 0, deletedTemplate: false }; }
  }
  if (row.mode === "template" && row.templateId) {
    try { await deps.content.pageTemplates.deleteCustom(ctx, { templateId: row.templateId }); return { trashedPages: 0, deletedTemplate: true }; }
    catch (err) { if (!(err instanceof AppError && err.code === "NOT_FOUND")) throw err; return { trashedPages: 0, deletedTemplate: false }; }
  }
  return { trashedPages: 0, deletedTemplate: false };
}

function makeUndoOp(deps: TemplateImportDeps) {
  return op<{ batchId: string }, UndoImportResponse>("workspace.update", (ctx) => deps.access.accessFacts(subjectOf(ctx)), async (ctx, { batchId }) => {
    const row = await findImportBatch(deps.db, ctx.workspaceId, batchId);
    if (!row) throw new AppError("NOT_FOUND");
    if (row.status === "undone") return { batchId: ImportBatchId.parse(row.id), status: "undone", trashedPages: 0, deletedTemplate: false };
    if (row.status !== "completed") throw new AppError("CONFLICT", "Only completed imports can be undone");
    const outcome = await performUndo(deps, ctx, row);
    await updateImportBatch(deps.db, row.id, { status: "undone" });
    return { batchId: ImportBatchId.parse(row.id), status: "undone", ...outcome };
  });
}

export function createTemplateImportService(deps: TemplateImportDeps) {
  const previewZip = op<{ stream: Readable; contentLength?: number }, ImportPreviewResponse>("workspace.update", (ctx) => deps.access.accessFacts(subjectOf(ctx)), async (ctx, { stream, contentLength }) => {
    if (contentLength !== undefined && contentLength > IMPORT_ZIP_MAX_BYTES) throw new AppError("PAYLOAD_TOO_LARGE", "ZIP archive exceeds the 50 MB limit");
    const buf = await readStreamBounded(stream, IMPORT_ZIP_MAX_BYTES);
    const stagingId = deps.newId();
    const parsed = parseNotionZipEntries(readSafeZip(buf), stagingId);
    await deps.blob.put(stagingKey(ctx.workspaceId, stagingId), Readable.from(buf), { contentType: "application/zip", contentLength: buf.length });
    return parsed.preview;
  });
  const previewApi = op<{ url: string; token: string }, ImportPreviewResponse>("workspace.update", (ctx) => deps.access.accessFacts(subjectOf(ctx)), async (_ctx, { url, token }) =>
    (await loadNotionApiPageTree({ fetch: deps.fetch, token, apiBase: `${deps.notionApiBase}/v1`, url })).preview);
  const getStatus = op<{ batchId: string }, ImportBatchStatusResponse>("workspace.update", (ctx) => deps.access.accessFacts(subjectOf(ctx)), async (ctx, { batchId }) => {
    const row = await findImportBatch(deps.db, ctx.workspaceId, batchId);
    if (!row) throw new AppError("NOT_FOUND");
    return toStatusResponse(row);
  });
  async function runJob(payload: NotionTemplateImportPayload): Promise<void> {
    const row = await findImportBatch(deps.db, payload.workspaceId, payload.batchId);
    if (!row || row.status === "completed" || row.status === "undone") return;
    const ctx = await deps.access.scopeCtx(makeActorCtx(deps, payload.actorUserId), payload.workspaceId);
    if (row.createdPageIds.length > 0) await rollbackPartialPages(deps, ctx, row.createdPageIds);
    const createdPageIds: string[] = [];
    await updateImportBatch(deps.db, row.id, { status: "running", createdPageIds: [], progress: { phase: "parsing", done: 0, total: 1 } });
    try { await (row.source === "zip" ? runZipJob(deps, ctx, { row, payload, createdPageIds }) : runApiJob(deps, ctx, { row, payload, createdPageIds })); }
    catch (err) {
      await rollbackPartialPages(deps, ctx, createdPageIds);
      await updateImportBatch(deps.db, row.id, { status: "failed", error: (err instanceof Error ? err.message : "Import failed").slice(0, 1_000) });
    } finally {
      if (row.stagingBlobKey) {
        await deps.blob.delete(row.stagingBlobKey).catch(() => undefined);
        await updateImportBatch(deps.db, row.id, { stagingBlobKey: null }).catch(() => undefined);
      }
    }
  }
  return { previewZip, previewApi, start: makeStartOp(deps), getStatus, undo: makeUndoOp(deps), runJob };
}

export type TemplateImportService = ReturnType<typeof createTemplateImportService>;
