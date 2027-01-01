import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, primaryKey, text, timestamp, type PgTableExtraConfigValue } from "drizzle-orm/pg-core";
import { workspaces } from "../workspaces/tables.ts";

// drizzle-kit globs only `modules/*/tables.ts`, so sub-area tables reach the migration through this barrel.
export { pages } from "./pages/tables.ts";
export { favorites } from "./favorites/tables.ts";
export { blocks, pageDocs } from "./docs/tables.ts";
export { pageEditors } from "./docs/editors/tables.ts";
export { collectionProperties, collections, pageEmbeds, views } from "./schema/tables.ts";

// Importer bookkeeping: maps an external id (Notion) to our id. No activity, no events, not exposed by any API.
// `target_id` is polymorphic and has no FK: the target may be trashed or purged.
export const externalRefs = pgTable(
  "external_refs",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "restrict" }),
    source: text("source").notNull(),
    targetType: text("target_type").notNull(),
    externalId: text("external_id").notNull(),
    targetId: text("target_id").notNull(),
    meta: jsonb("meta"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table): PgTableExtraConfigValue[] => [
    primaryKey({ columns: [table.workspaceId, table.source, table.targetType, table.externalId] }),
    check("external_refs_source_check", sql`${table.source} IN ('notion')`),
    check(
      "external_refs_target_type_check",
      sql`${table.targetType} IN ('collection', 'property', 'option', 'view', 'row', 'file', 'comment')`,
    ),
    check("external_refs_external_id_len", sql`char_length(${table.externalId}) <= 300`),
    index("external_refs_target_idx").on(table.workspaceId, table.targetType, table.targetId),
  ],
);

// Reusable workspace page templates (e.g., imported from Notion and saved to the gallery).
export const workspaceTemplates = pgTable(
  "workspace_templates",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    createdBy: text("created_by").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    category: text("category").notNull().default("Custom"),
    icon: text("icon").notNull().default("📄"),
    cover: jsonb("cover").notNull(),
    specJson: jsonb("spec_json").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table): PgTableExtraConfigValue[] => [
    index("workspace_templates_workspace_idx").on(table.workspaceId),
    check("workspace_templates_title_len", sql`char_length(${table.title}) BETWEEN 1 AND 300`),
  ],
);
