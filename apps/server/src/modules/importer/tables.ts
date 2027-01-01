import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, timestamp, type PgTableExtraConfigValue } from "drizzle-orm/pg-core";
import { workspaces } from "../workspaces/tables.ts";

// Tracks asynchronous Notion template imports (zip upload or direct API) and supports one-step undo.
export const importBatches = pgTable(
  "import_batches",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    teamId: text("team_id"),
    createdBy: text("created_by").notNull(),
    source: text("source").notNull(),
    mode: text("mode").notNull(),
    status: text("status").notNull(),
    rootPageId: text("root_page_id"),
    templateId: text("template_id"),
    createdPageIds: jsonb("created_page_ids").notNull().default([]),
    createdCollectionIds: jsonb("created_collection_ids").notNull().default([]),
    createdFileIds: jsonb("created_file_ids").notNull().default([]),
    progress: jsonb("progress").notNull().default({ phase: "queued", done: 0, total: 0 }),
    report: jsonb("report"),
    error: text("error"),
    stagingBlobKey: text("staging_blob_key"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table): PgTableExtraConfigValue[] => [
    index("import_batches_workspace_created_idx").on(table.workspaceId, table.createdAt),
    check("import_batches_source_check", sql`${table.source} IN ('zip', 'notion-api')`),
    check("import_batches_mode_check", sql`${table.mode} IN ('pages', 'template')`),
    check(
      "import_batches_status_check",
      sql`${table.status} IN ('pending', 'running', 'completed', 'failed', 'undone')`,
    ),
  ],
);
