import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  ImportBatchStatus,
  ImportProgress,
  ImportReport,
  type ImportMode,
  type ImportSourceKind,
  type PageId,
  type TeamId,
  type UserId,
  type WorkspaceId,
} from "@tn/core/contracts";
import type { Db } from "../../../db/client.ts";
import { importBatches } from "../tables.ts";

export type ImportBatchRow = {
  id: string;
  workspaceId: string;
  teamId: string | null;
  createdBy: string;
  source: ImportSourceKind;
  mode: ImportMode;
  status: ImportBatchStatus;
  rootPageId: string | null;
  templateId: string | null;
  createdPageIds: string[];
  createdCollectionIds: string[];
  createdFileIds: string[];
  progress: ImportProgress;
  report: ImportReport | null;
  error: string | null;
  stagingBlobKey: string | null;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
};

const StringArray = z.array(z.string());

function toStringList(raw: unknown): string[] {
  const parsed = StringArray.safeParse(raw);
  return parsed.success ? parsed.data : [];
}

function toBatchRow(raw: typeof importBatches.$inferSelect): ImportBatchRow {
  const statusParsed = ImportBatchStatus.safeParse(raw.status);
  const progressParsed = ImportProgress.safeParse(raw.progress);
  const reportParsed = raw.report === null ? null : ImportReport.safeParse(raw.report);
  return {
    ...raw,
    source: raw.source === "notion-api" ? "notion-api" : "zip",
    mode: raw.mode === "template" ? "template" : "pages",
    status: statusParsed.success ? statusParsed.data : "failed",
    createdPageIds: toStringList(raw.createdPageIds),
    createdCollectionIds: toStringList(raw.createdCollectionIds),
    createdFileIds: toStringList(raw.createdFileIds),
    progress: progressParsed.success ? progressParsed.data : { phase: "queued", done: 0, total: 0 },
    report: reportParsed !== null && reportParsed.success ? reportParsed.data : null,
  };
}

export async function insertImportBatch(
  db: Pick<Db, "orm">,
  input: {
    id: string;
    workspaceId: WorkspaceId;
    teamId: TeamId | null;
    createdBy: UserId;
    source: ImportSourceKind;
    mode: ImportMode;
    stagingBlobKey: string | null;
  },
): Promise<ImportBatchRow> {
  const now = new Date();
  const [row] = await db.orm
    .insert(importBatches)
    .values({
      id: input.id,
      workspaceId: input.workspaceId,
      teamId: input.teamId,
      createdBy: input.createdBy,
      source: input.source,
      mode: input.mode,
      status: "pending",
      progress: { phase: "queued", done: 0, total: 0 },
      stagingBlobKey: input.stagingBlobKey,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (!row) throw new Error("Failed to insert import batch");
  return toBatchRow(row);
}

export async function findImportBatch(
  db: Pick<Db, "orm">,
  workspaceId: WorkspaceId,
  batchId: string,
): Promise<ImportBatchRow | null> {
  const [row] = await db.orm
    .select()
    .from(importBatches)
    .where(and(eq(importBatches.workspaceId, workspaceId), eq(importBatches.id, batchId)))
    .limit(1);
  return row ? toBatchRow(row) : null;
}

export async function updateImportBatch(
  db: Pick<Db, "orm">,
  batchId: string,
  patch: Partial<{
    status: ImportBatchStatus;
    rootPageId: PageId | null;
    templateId: string | null;
    createdPageIds: string[];
    createdCollectionIds: string[];
    createdFileIds: string[];
    progress: ImportProgress;
    report: ImportReport | null;
    error: string | null;
    stagingBlobKey: string | null;
    completedAt: Date | null;
  }>,
): Promise<void> {
  await db.orm
    .update(importBatches)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(importBatches.id, batchId));
}
