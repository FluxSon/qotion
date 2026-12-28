import type { UserId } from "@tn/core/contracts";
import type { PoolClient } from "pg";
import type { Db } from "../db/client.ts";
import { AppError } from "../errors.ts";

async function findSoleOwnedSharedWorkspace(client: PoolClient, userId: UserId): Promise<boolean> {
  const res = await client.query<{ id: string }>(
    `SELECT w.id
     FROM workspaces w
     WHERE w.kind = 'shared'
       AND w.deleted_at IS NULL
       AND EXISTS (
         SELECT 1 FROM workspace_members wm
         WHERE wm.workspace_id = w.id AND wm.user_id = $1 AND wm.role = 'owner'
       )
       AND NOT EXISTS (
         SELECT 1 FROM workspace_members wm2
         WHERE wm2.workspace_id = w.id AND wm2.user_id <> $1 AND wm2.role = 'owner'
       )
     LIMIT 1`,
    [userId],
  );
  return res.rows.length > 0;
}

async function reassignSharedOwnership(client: PoolClient, userId: UserId): Promise<void> {
  const fallback = await client.query<{ id: string }>(
    `SELECT id FROM "user" WHERE id <> $1 ORDER BY (role = 'admin') DESC, created_at ASC LIMIT 1`,
    [userId],
  );
  const successorId = fallback.rows[0]?.id;
  if (!successorId) return;
  await client.query(`UPDATE workspaces SET created_by = $2 WHERE created_by = $1 AND kind = 'shared'`, [userId, successorId]);
  await client.query(`UPDATE teams SET created_by = $2 WHERE created_by = $1`, [userId, successorId]);
  await client.query(`DELETE FROM teams WHERE owner_user_id = $1`, [userId]);
}

async function deletePersonalWorkspaces(client: PoolClient, userId: UserId): Promise<void> {
  const personal = await client.query<{ id: string }>(
    `SELECT id FROM workspaces WHERE created_by = $1 AND kind = 'personal'`,
    [userId],
  );
  for (const row of personal.rows) {
    await client.query(`DELETE FROM activity WHERE workspace_id = $1`, [row.id]);
    await client.query(`DELETE FROM workspace_counters WHERE workspace_id = $1`, [row.id]);
    await client.query(`DELETE FROM workspaces WHERE id = $1`, [row.id]);
  }
}

/**
 * Safely clears or reassigns ON DELETE RESTRICT foreign keys before deleting a user row.
 * Refuses with LAST_OWNER if the user is the sole owner of a shared workspace.
 */
export async function prepareUserDeletion(db: Db, userId: UserId): Promise<void> {
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    if (await findSoleOwnedSharedWorkspace(client, userId)) {
      throw new AppError("LAST_OWNER", "Transfer ownership of shared workspaces before deleting this user");
    }
    await client.query(`DELETE FROM notifications WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM notification_prefs WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM page_watches WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM digest_runs WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM api_tokens WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM mcp_grants WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM user_prefs WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM team_members WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM team_join_requests WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM workspace_members WHERE user_id = $1`, [userId]);
    await deletePersonalWorkspaces(client, userId);
    await reassignSharedOwnership(client, userId);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
