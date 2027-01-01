import { z } from "zod";
import { ImportBatchId } from "../api/v1/import-templates.ts";
import { PageId, TeamId, UserId, WorkspaceId } from "../ids.ts";

export const NotionTemplateImportPayload = z
  .object({
    v: z.literal(1),
    batchId: ImportBatchId,
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    teamId: TeamId.nullable().optional(),
    parentPageId: PageId.nullable().optional(),
    /** Encrypted one-time Notion token for API imports; never logged or stored in DB. */
    encryptedToken: z.string().optional(),
    url: z.string().optional(),
    templateTitle: z.string().optional(),
    templateDescription: z.string().optional(),
  })
  .meta({ id: "NotionTemplateImportPayload", description: "pg-boss job payload for background Notion template import" });
export type NotionTemplateImportPayload = z.infer<typeof NotionTemplateImportPayload>;

export function parseNotionTemplateImportPayload(raw: unknown): NotionTemplateImportPayload {
  return NotionTemplateImportPayload.parse(raw);
}
