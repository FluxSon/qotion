import { z } from "zod";
import { PageId, TeamId, Uuid, WorkspaceId } from "../../ids.ts";
import { ImportReport } from "../../import/report.ts";
import { PageTemplateId } from "./page-templates.ts";

export const IMPORT_ZIP_MAX_BYTES = 50 * 1024 * 1024;
export const IMPORT_ZIP_MAX_UNCOMPRESSED_BYTES = 150 * 1024 * 1024;
export const IMPORT_ZIP_MAX_ENTRIES = 2_000;
export const IMPORT_ZIP_MAX_RATIO = 100;

export const ImportBatchId = Uuid.meta({ id: "ImportBatchId", description: "Unique identifier of a Notion template import batch" });
export type ImportBatchId = z.infer<typeof ImportBatchId>;

export const ImportSourceKind = z.enum(["zip", "notion-api"]).meta({ id: "ImportSourceKind", description: "Where the Notion template came from" });
export type ImportSourceKind = z.infer<typeof ImportSourceKind>;

export const ImportMode = z.enum(["pages", "template"]).meta({ id: "ImportMode", description: "Create live pages in a teamspace or save a reusable workspace template" });
export type ImportMode = z.infer<typeof ImportMode>;

export const ImportBatchStatus = z
  .enum(["pending", "running", "completed", "failed", "undone"])
  .meta({ id: "ImportBatchStatus", description: "Lifecycle state of a background Notion template import" });
export type ImportBatchStatus = z.infer<typeof ImportBatchStatus>;

export const ImportPreviewProperty = z
  .object({
    name: z.string().max(200),
    type: z.string().max(64),
    note: z.string().max(300).optional(),
  })
  .meta({ id: "ImportPreviewProperty", description: "A detected CSV or Notion database property and its inferred Qotion type" });
export type ImportPreviewProperty = z.infer<typeof ImportPreviewProperty>;

export type ImportPreviewNode = {
  title: string;
  kind: "page" | "database";
  icon?: string | null;
  rowCount?: number;
  assetCount?: number;
  properties?: ImportPreviewProperty[];
  children: ImportPreviewNode[];
};

const ImportPreviewNodeBase = z.object({
  title: z.string().max(500),
  kind: z.enum(["page", "database"]),
  icon: z.string().max(32).nullable().optional(),
  rowCount: z.number().int().min(0).optional(),
  assetCount: z.number().int().min(0).optional(),
  properties: z.array(ImportPreviewProperty).optional(),
});

export const ImportPreviewNodeSchema: z.ZodType<ImportPreviewNode> = z
  .lazy(() => ImportPreviewNodeBase.extend({ children: z.array(ImportPreviewNodeSchema) }))
  .meta({ id: "ImportPreviewNode", description: "A page or database node in the dry-run import preview tree" });

export const ImportPreviewResponse = z
  .object({
    source: ImportSourceKind,
    title: z.string().max(300),
    stagingId: z.string().max(128).optional(),
    root: ImportPreviewNodeSchema,
    pageCount: z.number().int().min(0),
    databaseCount: z.number().int().min(0),
    assetCount: z.number().int().min(0),
    warnings: z.array(z.string().max(1_000)),
  })
  .meta({ id: "ImportPreviewResponse", description: "Dry-run preview of a Notion export zip or API page tree before importing" });
export type ImportPreviewResponse = z.infer<typeof ImportPreviewResponse>;

export const NotionApiPreviewBody = z
  .strictObject({
    url: z.url({ protocol: /^https$/ }).max(2_000),
    token: z.string().min(10).max(512),
  })
  .meta({ id: "NotionApiPreviewBody", description: "One-time Notion page or database URL and integration token for dry-run preview" });
export type NotionApiPreviewBody = z.infer<typeof NotionApiPreviewBody>;

export const StartTemplateImportBody = z
  .strictObject({
    source: ImportSourceKind,
    mode: ImportMode,
    teamId: TeamId.optional(),
    parentPageId: PageId.nullable().optional(),
    stagingId: z.string().min(1).max(128).optional(),
    url: z.url({ protocol: /^https$/ }).max(2_000).optional(),
    token: z.string().min(10).max(512).optional(),
    templateTitle: z.string().min(1).max(300).optional(),
    templateDescription: z.string().max(2_000).optional(),
  })
  .refine((b) => b.source !== "zip" || b.stagingId !== undefined, { path: ["stagingId"], message: "zip imports require stagingId" })
  .refine((b) => b.source !== "notion-api" || (b.url !== undefined && b.token !== undefined), { path: ["url"], message: "notion-api imports require url and token" })
  .refine((b) => b.mode !== "pages" || b.teamId !== undefined, { path: ["teamId"], message: "pages mode requires teamId" })
  .meta({ id: "StartTemplateImportBody", description: "Starts a background Notion template import job" });
export type StartTemplateImportBody = z.infer<typeof StartTemplateImportBody>;

export const StartTemplateImportResponse = z
  .object({
    batchId: ImportBatchId,
    status: ImportBatchStatus,
  })
  .meta({ id: "StartTemplateImportResponse", description: "Queued background import batch" });
export type StartTemplateImportResponse = z.infer<typeof StartTemplateImportResponse>;

export const ImportProgress = z
  .object({
    phase: z.string().max(64),
    done: z.number().int().min(0),
    total: z.number().int().min(0),
  })
  .meta({ id: "ImportProgress", description: "Live progress counters for a running import batch" });
export type ImportProgress = z.infer<typeof ImportProgress>;

export const ImportBatchStatusResponse = z
  .object({
    batchId: ImportBatchId,
    workspaceId: WorkspaceId,
    source: ImportSourceKind,
    mode: ImportMode,
    status: ImportBatchStatus,
    progress: ImportProgress,
    rootPageId: PageId.nullable(),
    templateId: PageTemplateId.nullable(),
    report: ImportReport.nullable(),
    error: z.string().max(1_000).nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
    completedAt: z.string().nullable(),
  })
  .meta({ id: "ImportBatchStatusResponse", description: "Current status and outcome of a Notion template import batch" });
export type ImportBatchStatusResponse = z.infer<typeof ImportBatchStatusResponse>;

export const UndoImportResponse = z
  .object({
    batchId: ImportBatchId,
    status: ImportBatchStatus,
    trashedPages: z.number().int().min(0),
    deletedTemplate: z.boolean(),
  })
  .meta({ id: "UndoImportResponse", description: "Result of undoing a completed import batch" });
export type UndoImportResponse = z.infer<typeof UndoImportResponse>;

export const ImportBatchIdParam = z
  .object({
    workspaceId: WorkspaceId,
    batchId: ImportBatchId,
  })
  .meta({ description: "Workspace and import batch identifiers" });
export type ImportBatchIdParam = z.infer<typeof ImportBatchIdParam>;
