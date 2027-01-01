import {
  EmptyBody,
  IMPORT_ZIP_MAX_BYTES,
  ImportBatchIdParam,
  ImportBatchStatusResponse,
  ImportPreviewResponse,
  NotionApiPreviewBody,
  StartTemplateImportBody,
  StartTemplateImportResponse,
  UndoImportResponse,
  WorkspaceParams,
} from "@tn/core/contracts";
import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { requireActor } from "../../http/request-ctx.ts";
import { routeSchema } from "../../http/route-doc.ts";
import type { WorkspaceAccess } from "../workspaces/index.ts";
import type { TemplateImportService } from "./template-import/service.ts";

export interface ImporterRoutesOptions {
  templateImport: TemplateImportService;
  access: WorkspaceAccess;
}

const ZIP_CONTENT_TYPES = ["application/octet-stream", "application/zip", "application/x-zip-compressed"];
const BATCH_ID = "01950000-0000-7000-8000-000000000099";
const WS_ID = "01950000-0000-7000-8000-000000000010";
const PREVIEW_EXAMPLE = {
  source: "zip" as const,
  title: "Project Tracker",
  stagingId: "abc123def456",
  root: { title: "Project Tracker", kind: "page" as const, assetCount: 1, children: [] },
  pageCount: 1,
  databaseCount: 0,
  assetCount: 1,
  warnings: [],
};
const STATUS_EXAMPLE = {
  batchId: BATCH_ID,
  workspaceId: WS_ID,
  source: "zip" as const,
  mode: "pages" as const,
  status: "completed" as const,
  progress: { phase: "done", done: 1, total: 1 },
  rootPageId: null,
  templateId: null,
  report: null,
  error: null,
  createdAt: "2027-01-01T00:00:00.000Z",
  updatedAt: "2027-01-01T00:00:01.000Z",
  completedAt: "2027-01-01T00:00:01.000Z",
};

function declaredLength(raw: string | undefined): number | undefined {
  return raw !== undefined && /^\d{1,15}$/.test(raw) ? Number(raw) : undefined;
}

function registerPreviewRoutes(app: FastifyInstance, opts: ImporterRoutesOptions): void {
  const { templateImport, access } = opts;
  app.register(async (scope) => {
    for (const ct of ZIP_CONTENT_TYPES) scope.addContentTypeParser(ct, (_req, payload, done) => done(null, payload));
    scope.withTypeProvider<ZodTypeProvider>().post("/api/v1/workspaces/:workspaceId/imports/notion/zip/preview", {
      bodyLimit: IMPORT_ZIP_MAX_BYTES,
      config: { allowContentTypes: ZIP_CONTENT_TYPES },
      schema: routeSchema({
        operationId: "previewNotionZipImport", summary: "Upload and preview a Notion export ZIP",
        description: "Safely extracts and validates a Notion Markdown & CSV export ZIP, stages it temporarily, and returns a dry-run tree preview.",
        tags: ["pages"], auth: "session", params: WorkspaceParams,
        response: { status: 200, schema: ImportPreviewResponse, description: "Dry-run import preview", example: PREVIEW_EXAMPLE },
        errors: ["FORBIDDEN", "VALIDATION_FAILED", "PAYLOAD_TOO_LARGE"],
      }),
    }, async (req) => {
      const ctx = await access.scopeCtx(requireActor(req), req.params.workspaceId);
      return templateImport.previewZip(ctx, { stream: req.raw, contentLength: declaredLength(req.headers["content-length"]) });
    });
  });

  app.withTypeProvider<ZodTypeProvider>().post("/api/v1/workspaces/:workspaceId/imports/notion/api/preview", {
    schema: routeSchema({
      operationId: "previewNotionApiImport", summary: "Preview a Notion page via API URL and one-time token",
      description: "Fetches a Notion page or database using a one-time integration token (never stored or logged) and returns a dry-run preview.",
      tags: ["pages"], auth: "session", params: WorkspaceParams, body: NotionApiPreviewBody,
      response: { status: 200, schema: ImportPreviewResponse, description: "Dry-run import preview", example: { ...PREVIEW_EXAMPLE, source: "notion-api" as const } },
      errors: ["FORBIDDEN", "VALIDATION_FAILED", "IMPORT_SOURCE_FAILED"],
    }),
  }, async (req) => templateImport.previewApi(await access.scopeCtx(requireActor(req), req.params.workspaceId), req.body));
}

function registerBatchRoutes(app: FastifyInstance, opts: ImporterRoutesOptions): void {
  const { templateImport, access } = opts;
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.post("/api/v1/workspaces/:workspaceId/imports/notion/start", {
    schema: routeSchema({
      operationId: "startNotionTemplateImport", summary: "Start a background Notion template import",
      description: "Enqueues a pg-boss background job to import the previewed Notion template as live pages or a reusable workspace template.",
      tags: ["pages"], auth: "session", params: WorkspaceParams, body: StartTemplateImportBody,
      response: { status: 201, schema: StartTemplateImportResponse, description: "Queued import batch", example: { batchId: BATCH_ID, status: "pending" as const } },
      errors: ["FORBIDDEN", "VALIDATION_FAILED", "NOT_FOUND"],
    }),
  }, async (req, reply) => reply.code(201).send(await templateImport.start(await access.scopeCtx(requireActor(req), req.params.workspaceId), req.body)));

  typed.get("/api/v1/workspaces/:workspaceId/imports/notion/:batchId", {
    schema: routeSchema({
      operationId: "getNotionImportStatus", summary: "Get status of a Notion template import batch",
      description: "Returns progress, status, created root page or template ID, and any warnings or error for an import batch.",
      tags: ["pages"], auth: "session", params: ImportBatchIdParam,
      response: { status: 200, schema: ImportBatchStatusResponse, description: "Import batch status", example: STATUS_EXAMPLE },
      errors: ["NOT_FOUND"],
    }),
  }, async (req) => templateImport.getStatus(await access.scopeCtx(requireActor(req), req.params.workspaceId), { batchId: req.params.batchId }));

  typed.post("/api/v1/workspaces/:workspaceId/imports/notion/:batchId/undo", {
    schema: routeSchema({
      operationId: "undoNotionImport", summary: "Undo a completed Notion template import",
      description: "Trashes the imported root page (and subtree) or deletes the created workspace template.",
      tags: ["pages"], auth: "session", params: ImportBatchIdParam, body: EmptyBody,
      response: { status: 200, schema: UndoImportResponse, description: "Undo outcome", example: { batchId: BATCH_ID, status: "undone" as const, trashedPages: 1, deletedTemplate: false } },
      errors: ["FORBIDDEN", "NOT_FOUND"],
    }),
  }, async (req) => templateImport.undo(await access.scopeCtx(requireActor(req), req.params.workspaceId), { batchId: req.params.batchId }));
}

/** HTTP surface for in-app Notion template imports (zip upload, API preview, background job, undo). */
export const importerRoutes: FastifyPluginAsync<ImporterRoutesOptions> = async (app, opts) => {
  registerPreviewRoutes(app, opts);
  registerBatchRoutes(app, opts);
};
