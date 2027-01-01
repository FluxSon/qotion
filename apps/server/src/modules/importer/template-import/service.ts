import { Readable } from "node:stream";
import {
  IMPORT_ZIP_MAX_BYTES,
  ImportBatchId,
  PageId,
  PageTemplateId,
  WorkspaceId,
  type DocBlock,
  type ImportBatchStatusResponse,
  type ImportInline,
  type ImportPreviewResponse,
  type InlineContent,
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
import type {
  CollectionService,
  DocWriter,
  PageService,
  PageTemplateService,
  PropertyService,
  RowService,
  ViewService,
} from "../../content/index.ts";
import type { FileIngest } from "../../files/index.ts";
import { op, type WorkspaceAccess } from "../../workspaces/index.ts";
import { loadNotionApiPageTree } from "../sources/notion-api/page-tree.ts";
import { notionMarkdownToBlocks } from "../sources/notion-markdown.ts";
import { parsedExportToTemplateSpec, parseNotionZipEntries, type ParsedNotionExport, type ParsedPageNode } from "../sources/notion-zip/parse-export.ts";
import { readSafeZip } from "../sources/notion-zip/zip-reader.ts";
import { createCsvDatabase, ingestPageAssets } from "./exec-zip.ts";
import { findImportBatch, insertImportBatch, updateImportBatch, type ImportBatchRow } from "./repo.ts";
import { decryptImportToken, encryptImportToken } from "./token-crypto.ts";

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

const STAGING_PREFIX = "imports/staging";
const stagingKey = (workspaceId: string, stagingId: string): string => `${STAGING_PREFIX}/${workspaceId}/${stagingId}.zip`;

function assertSafeStagingId(stagingId: string): void {
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(stagingId)) throw new AppError("VALIDATION_FAILED", "Invalid stagingId");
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
    if (total > maxBytes) throw new AppError("PAYLOAD_TOO_LARGE", "ZIP archive exceeds the 50 MB limit");
    chunks.push(buf);
  }
  if (total === 0) throw new AppError("VALIDATION_FAILED", "Uploaded ZIP archive is empty");
  return Buffer.concat(chunks);
}

async function readBlobBuffer(blob: BlobStore, key: string): Promise<Buffer> {
  const got = await blob.get(key);
  if (!got) throw new AppError("NOT_FOUND", "Staged upload expired or was not found");
  return readStreamBounded(got.stream, IMPORT_ZIP_MAX_BYTES);
}

function toInline(items: readonly ImportInline[] | undefined): InlineContent {
  const out: InlineContent = [];
  for (const item of items ?? []) {
    if (item.type === "text") {
      out.push({
        type: "text", text: item.text,
        styles: { ...(item.bold ? { bold: true } : {}), ...(item.italic ? { italic: true } : {}), ...(item.code ? { code: true } : {}), ...(item.strike ? { strike: true } : {}) },
      });
    } else {
      out.push({ type: "link", href: item.href, content: item.content.map((t) => ({ type: "text", text: t.text, styles: {} })) });
    }
  }
  return out;
}

function importBlocksToDocBlocks(blocks: ReturnType<typeof notionMarkdownToBlocks>, newId: () => string): DocBlock[] {
  return blocks.map((b): DocBlock => {
    const id = newId();
    const children = b.children ? importBlocksToDocBlocks(b.children, newId) : [];
    if (b.type === "divider") return { id, type: "divider", children };
    if (b.type === "heading") return { id, type: "heading", props: { level: b.level ?? 1 }, content: toInline(b.content), children };
    if (b.type === "checkListItem") return { id, type: "checkListItem", props: { checked: b.checked ?? false }, content: toInline(b.content), children };
    if (b.type === "callout") return { id, type: "callout", props: { icon: b.icon ?? "💡" }, content: toInline(b.content), children };
    if (b.type === "bulletListItem" || b.type === "numberedListItem" || b.type === "paragraph") return { id, type: b.type, content: toInline(b.content), children };
    return { id, type: "paragraph", content: toInline(b.content), children };
  });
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
  total: number;
  batchId: string;
};

async function createPageTree(deps: TemplateImportDeps, ctx: ServiceCtx, target: { node: ParsedPageNode; state: PageTreeState }): Promise<PageId> {
  const { node, state } = target;
  const created = await deps.content.pages.create({ ...ctx, clientMutationId: deps.newId() }, { teamId: state.teamId, parentPageId: state.parentPageId, afterId: null, title: node.title.slice(0, 200) || "Untitled" });
  const pageId = created.page.id;
  state.createdPageIds.push(pageId);
  const imageBlocks = await ingestPageAssets(deps, ctx, { node, pageId, parsed: state.parsed, createdFileIds: state.createdFileIds });
  const textBlocks = node.markdown.trim() ? importBlocksToDocBlocks(notionMarkdownToBlocks(node.markdown), deps.newId) : [];
  if (textBlocks.length + imageBlocks.length > 0) {
    await deps.content.docs.createFromBlocks({ ...ctx, clientMutationId: deps.newId() }, { pageId, blocks: [...textBlocks, ...imageBlocks], onlyIfBlank: "replace" });
  }
  for (const dbNode of node.databases) {
    await createCsvDatabase(deps, ctx, { dbNode, teamId: state.teamId, parentPageId: pageId, createdCollectionIds: state.createdCollectionIds, createdPageIds: state.createdPageIds });
  }
  await updateImportBatch(deps.db, state.batchId, {
    createdPageIds: state.createdPageIds, createdCollectionIds: state.createdCollectionIds, createdFileIds: state.createdFileIds,
    progress: { phase: "pages", done: Math.min(state.createdPageIds.length, state.total), total: state.total },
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
  const state: PageTreeState = { parsed, teamId: o.payload.teamId, parentPageId: o.payload.parentPageId ?? null, createdPageIds: o.createdPageIds, createdCollectionIds: [], createdFileIds: [], total: countPages(parsed.root), batchId: o.row.id };
  const rootPageId = await createPageTree(deps, ctx, { node: parsed.root, state });
  await updateImportBatch(deps.db, o.row.id, { status: "completed", rootPageId, createdPageIds: state.createdPageIds, createdCollectionIds: state.createdCollectionIds, createdFileIds: state.createdFileIds, progress: { phase: "done", done: state.createdPageIds.length, total: state.createdPageIds.length }, completedAt: deps.now() });
}

async function runApiJob(deps: TemplateImportDeps, ctx: ServiceCtx, o: { row: ImportBatchRow; payload: NotionTemplateImportPayload; createdPageIds: string[] }) {
  if (!o.payload.encryptedToken || !o.payload.url || !o.payload.teamId) throw new AppError("VALIDATION_FAILED", "Missing Notion API import parameters");
  const tree = await loadNotionApiPageTree({ fetch: deps.fetch, token: decryptImportToken(o.payload.encryptedToken, deps.secret), apiBase: `${deps.notionApiBase}/v1`, url: o.payload.url });
  const created = await deps.content.pages.create({ ...ctx, clientMutationId: deps.newId() }, { teamId: o.payload.teamId, parentPageId: o.payload.parentPageId ?? null, afterId: null, title: tree.title.slice(0, 200) || "Untitled" });
  o.createdPageIds.push(created.page.id);
  if (tree.blocks.length > 0) await deps.content.docs.createFromBlocks({ ...ctx, clientMutationId: deps.newId() }, { pageId: created.page.id, blocks: importBlocksToDocBlocks(tree.blocks, deps.newId), onlyIfBlank: "replace" });
  await updateImportBatch(deps.db, o.row.id, { status: "completed", rootPageId: created.page.id, createdPageIds: o.createdPageIds, progress: { phase: "done", done: 1, total: 1 }, completedAt: deps.now() });
}

async function rollbackPartialPages(deps: TemplateImportDeps, ctx: ServiceCtx, pageIds: readonly string[]): Promise<void> {
  if (!pageIds[0]) return;
  await deps.content.pages.trash({ ...ctx, clientMutationId: deps.newId() }, { pageId: PageId.parse(pageIds[0]) }).catch(() => undefined);
}

function buildJobPayload(o: { batchId: ImportBatchId; workspaceId: WorkspaceId; actorUserId: UserId; body: StartTemplateImportBody; secret: string }): NotionTemplateImportPayload {
  const { body } = o;
  const encryptedToken = body.source === "notion-api" && body.token ? encryptImportToken(body.token, o.secret) : undefined;
  return {
    v: 1,
    batchId: o.batchId,
    workspaceId: o.workspaceId,
    actorUserId: o.actorUserId,
    teamId: body.teamId ?? null,
    parentPageId: body.parentPageId ?? null,
    ...(encryptedToken ? { encryptedToken } : {}),
    ...(body.url ? { url: body.url } : {}),
    ...(body.templateTitle ? { templateTitle: body.templateTitle } : {}),
    ...(body.templateDescription ? { templateDescription: body.templateDescription } : {}),
  };
}

function makeStartOp(deps: TemplateImportDeps) {
  return op<StartTemplateImportBody, StartTemplateImportResponse>("workspace.update", (ctx) => deps.access.accessFacts(subjectOf(ctx)), async (ctx, body) => {
    if (ctx.actor.kind !== "user") throw new AppError("FORBIDDEN");
    const batchId = ImportBatchId.parse(deps.newId());
    if (body.source === "zip") assertSafeStagingId(body.stagingId ?? "");
    const blobKey = body.source === "zip" ? stagingKey(ctx.workspaceId, body.stagingId ?? "") : null;
    const payload = buildJobPayload({ batchId, workspaceId: ctx.workspaceId, actorUserId: ctx.actor.userId, body, secret: deps.secret });
    await insertImportBatch(deps.db, { id: batchId, workspaceId: ctx.workspaceId, teamId: body.teamId ?? null, createdBy: ctx.actor.userId, source: body.source, mode: body.mode, stagingBlobKey: blobKey });
    await withWrite(deps.write, ctx, {
      intent: { verb: "workspace.changed", targetType: "workspace", targetId: ctx.workspaceId },
      run: async (_tx, s) => { await deps.write.jobs.enqueue(s.tx, "notion-template-import", payload, { singletonKey: batchId }); return { result: null, activity: null }; },
      replay: async () => null,
    });
    return { batchId, status: "pending" };
  });
}

function makeUndoOp(deps: TemplateImportDeps) {
  return op<{ batchId: string }, UndoImportResponse>("workspace.update", (ctx) => deps.access.accessFacts(subjectOf(ctx)), async (ctx, { batchId }) => {
    const row = await findImportBatch(deps.db, ctx.workspaceId, batchId);
    if (!row) throw new AppError("NOT_FOUND");
    if (row.status === "undone") return { batchId: ImportBatchId.parse(row.id), status: "undone", trashedPages: 0, deletedTemplate: false };
    let trashedPages = 0;
    let deletedTemplate = false;
    if (row.mode === "pages" && row.rootPageId) {
      try { await deps.content.pages.trash(ctx, { pageId: PageId.parse(row.rootPageId) }); trashedPages = row.createdPageIds.length || 1; }
      catch (err) { if (!(err instanceof AppError && err.code === "PAGE_TRASHED")) throw err; }
    } else if (row.mode === "template" && row.templateId) {
      await deps.content.pageTemplates.deleteCustom(ctx, { templateId: row.templateId });
      deletedTemplate = true;
    }
    await updateImportBatch(deps.db, row.id, { status: "undone" });
    return { batchId: ImportBatchId.parse(row.id), status: "undone", trashedPages, deletedTemplate };
  });
}

export function createTemplateImportService(deps: TemplateImportDeps) {
  const previewZip = op<{ stream: Readable; contentLength?: number }, ImportPreviewResponse>("workspace.update", (ctx) => deps.access.accessFacts(subjectOf(ctx)), async (ctx, { stream, contentLength }) => {
    if (contentLength !== undefined && contentLength > IMPORT_ZIP_MAX_BYTES) throw new AppError("PAYLOAD_TOO_LARGE", "ZIP archive exceeds the 50 MB limit");
    const buf = await readStreamBounded(stream, IMPORT_ZIP_MAX_BYTES);
    const stagingId = deps.newId().replace(/-/g, "");
    const parsed = parseNotionZipEntries(readSafeZip(buf), stagingId);
    await deps.blob.put(stagingKey(ctx.workspaceId, stagingId), Readable.from(buf), { contentType: "application/zip", contentLength: buf.length });
    return parsed.preview;
  });
  const previewApi = op<{ url: string; token: string }, ImportPreviewResponse>("workspace.update", (ctx) => deps.access.accessFacts(subjectOf(ctx)), async (_ctx, { url, token }) =>
    (await loadNotionApiPageTree({ fetch: deps.fetch, token, apiBase: `${deps.notionApiBase}/v1`, url })).preview);
  const getStatus = op<{ batchId: string }, ImportBatchStatusResponse>("workspace.read", (ctx) => deps.access.accessFacts(subjectOf(ctx)), async (ctx, { batchId }) => {
    const row = await findImportBatch(deps.db, ctx.workspaceId, batchId);
    if (!row) throw new AppError("NOT_FOUND");
    return toStatusResponse(row);
  });
  async function runJob(payload: NotionTemplateImportPayload): Promise<void> {
    const row = await findImportBatch(deps.db, payload.workspaceId, payload.batchId);
    if (!row || row.status === "completed" || row.status === "undone") return;
    const ctx = await deps.access.scopeCtx(makeActorCtx(deps, payload.actorUserId), payload.workspaceId);
    const createdPageIds: string[] = [];
    await updateImportBatch(deps.db, row.id, { status: "running", progress: { phase: "parsing", done: 0, total: 1 } });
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
