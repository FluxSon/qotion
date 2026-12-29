import { UserId, WorkspaceId } from "@tn/core/contracts";
import type { PoolClient } from "pg";
import type { Db } from "../db/client.ts";
import { purgeWorkspaceActivity } from "../db/purge-workspace.ts";
import { runInTx } from "../db/tx.ts";
import { AppError } from "../errors.ts";
import type { BlobStore } from "../infra/blob/port.ts";
import { purgeWorkspaceComments } from "../modules/comments/index.ts";
import { purgeWorkspaceContent } from "../modules/content/index.ts";
import { purgeWorkspaceFiles } from "../modules/files/index.ts";
import { purgeWorkspaceNotifications } from "../modules/notifications/index.ts";
import { deleteWorkspaceRow } from "../modules/workspaces/index.ts";

async function assertCanDeleteUser(client: PoolClient, userId: UserId): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(71001)");
  const target = await client.query<{ role: string; banned: boolean | null; ban_expires: Date | null }>(
    `SELECT role, banned, ban_expires FROM "user" WHERE id = $1 FOR UPDATE`,
    [userId],
  );
  const row = target.rows[0];
  if (!row) throw new AppError("NOT_FOUND");
  const targetIsActiveAdmin = row.role === "admin" && (row.banned !== true || (row.ban_expires !== null && new Date(row.ban_expires).getTime() <= Date.now()));
  if (targetIsActiveAdmin) {
    const admins = await client.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM "user" WHERE role = 'admin' AND (banned IS DISTINCT FROM true OR (ban_expires IS NOT NULL AND ban_expires <= now()))`,
    );
    if (Number(admins.rows[0]?.total ?? 0) <= 1) {
      throw new AppError("LAST_ADMIN", "Cannot delete the last remaining admin");
    }
  }
  const ownedShared = await client.query<{ id: string }>(
    `SELECT w.id FROM workspaces w
     WHERE w.kind = 'shared' AND w.deleted_at IS NULL
       AND EXISTS (SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = w.id AND wm.user_id = $1 AND wm.role = 'owner')
       AND NOT EXISTS (SELECT 1 FROM workspace_members wm2 WHERE wm2.workspace_id = w.id AND wm2.user_id <> $1 AND wm2.role = 'owner')
     LIMIT 1`,
    [userId],
  );
  if (ownedShared.rows.length > 0) {
    throw new AppError("LAST_OWNER", "Transfer ownership of shared workspaces before deleting this user");
  }
}

async function purgePersonalWorkspaces(db: Db, blob: BlobStore, userId: UserId): Promise<void> {
  const res = await db.pool.query<{ id: string }>(
    `SELECT id FROM workspaces WHERE created_by = $1 AND kind = 'personal'`,
    [userId],
  );
  for (const row of res.rows) {
    const wsId = WorkspaceId.parse(row.id);
    await runInTx(db.pool, (tx) => purgeWorkspaceNotifications({ orm: tx.orm }, wsId));
    await runInTx(db.pool, (tx) => purgeWorkspaceComments({ orm: tx.orm }, wsId));
    await runInTx(db.pool, (tx) => purgeWorkspaceContent({ orm: tx.orm }, wsId));
    await runInTx(db.pool, (tx) => purgeWorkspaceFiles({ db: { orm: tx.orm }, blob }, wsId));
    await runInTx(db.pool, (tx) => purgeWorkspaceActivity({ orm: tx.orm }, wsId));
    await deleteWorkspaceRow(db, wsId);
  }
}

async function clearUserRowsAndReassign(client: PoolClient, userId: UserId): Promise<void> {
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
  const fallback = await client.query<{ id: string }>(
    `SELECT id FROM "user" WHERE id <> $1 ORDER BY (role = 'admin') DESC, created_at ASC LIMIT 1`,
    [userId],
  );
  const successorId = fallback.rows[0]?.id;
  if (successorId) {
    await client.query(`UPDATE workspaces SET created_by = $2 WHERE created_by = $1 AND kind = 'shared'`, [userId, successorId]);
    await client.query(`UPDATE teams SET created_by = $2 WHERE created_by = $1`, [userId, successorId]);
    await client.query(`UPDATE teams SET owner_user_id = NULL, kind = 'team' WHERE owner_user_id = $1`, [userId]);
  }
  await client.query(`DELETE FROM oauth_access_token WHERE user_id = $1`, [userId]);
  await client.query(`DELETE FROM oauth_refresh_token WHERE user_id = $1`, [userId]);
  await client.query(`DELETE FROM oauth_consent WHERE user_id = $1`, [userId]);
}

/** Revokes all PATs and MCP grants for a banned user so they immediately lose MCP access. */
export async function revokeUserMcpCredentials(db: Db, userId: UserId): Promise<void> {
  await db.pool.query(`UPDATE api_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
  await db.pool.query(`UPDATE mcp_grants SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
}

/**
 * Validates invariants (LAST_ADMIN, LAST_OWNER), purges personal workspaces (including pages,
 * files + blobs, comments, notifications) via Qotion's purge helpers, and cleans all RESTRICT FKs.
 */
export async function prepareUserDeletion(db: Db, blob: BlobStore, userId: UserId): Promise<void> {
  const check = await db.pool.connect();
  try {
    await check.query("BEGIN");
    await assertCanDeleteUser(check, userId);
    await check.query("COMMIT");
  } catch (err) {
    await check.query("ROLLBACK");
    throw err;
  } finally {
    check.release();
  }
  await purgePersonalWorkspaces(db, blob, userId);
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await assertCanDeleteUser(client, userId);
    await clearUserRowsAndReassign(client, userId);
    await client.query(`DELETE FROM session WHERE user_id = $1`, [userId]);
    const deleted = await client.query(`DELETE FROM "user" WHERE id = $1 RETURNING id`, [userId]);
    if (deleted.rows.length === 0) throw new AppError("NOT_FOUND");
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
