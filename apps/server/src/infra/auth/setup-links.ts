import { createHash, randomBytes } from "node:crypto";
import { UserId } from "@tn/core/contracts";
import { and, eq, gt, isNull, lte, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { AppError } from "../../errors.ts";
import { setupLink, user } from "../../modules/identity/tables.ts";
import type { AuthUser } from "./port.ts";

type Orm = Pick<Db["orm"], "select" | "insert" | "delete" | "execute">;

const LINK_TTL_MS = 60 * 60 * 1000;

export function hashSetupToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** A null `userId` asks for the first-account link; the answer is null when an account already exists */
export async function issueSetupLink(
  db: Pick<Db, "orm">,
  input: { appUrl: string; userId: UserId | null; now: Date },
): Promise<string | null> {
  const { userId, now } = input;
  if (userId === null && (await hasUsers(db.orm))) return null;
  await db.orm.delete(setupLink).where(lte(setupLink.expiresAt, now));
  // One live recovery link per person: a new one replaces a link that went to the wrong place
  if (userId !== null) await db.orm.delete(setupLink).where(eq(setupLink.userId, userId));
  const token = randomBytes(32).toString("base64url");
  await db.orm
    .insert(setupLink)
    .values({ tokenHash: hashSetupToken(token), userId, expiresAt: new Date(now.getTime() + LINK_TTL_MS) });
  // The token sits after "#", which browsers never send, so it reaches no request log
  return `${new URL(input.appUrl).origin}/setup#${token}`;
}

/** Null means the link creates the first account; reading does not use it up */
export async function readSetupLink(orm: Orm, token: string): Promise<AuthUser | null> {
  const [link] = await orm.select({ userId: setupLink.userId }).from(setupLink).where(isLive(token));
  if (link === undefined) throw new AppError("SETUP_LINK_INVALID");
  return linkedUser(orm, link.userId);
}

/** Run it inside the transaction that acts on the link, so a failure gives the link back */
export async function consumeSetupLink(orm: Orm, token: string): Promise<AuthUser | null> {
  const owner = await readSetupLink(orm, token);
  if (owner === null) {
    // Blocks every other insert into "user" until commit, so a second link or a Google sign-up cannot also be first
    await orm.execute(sql`LOCK TABLE ${user} IN SHARE ROW EXCLUSIVE MODE`);
    await linkedUser(orm, null);
  }
  const used = await orm.delete(setupLink).where(isLive(token)).returning({ tokenHash: setupLink.tokenHash });
  if (used.length === 0) throw new AppError("SETUP_LINK_INVALID");
  // Otherwise they would come back to life if that first user were ever deleted
  if (owner === null) await orm.delete(setupLink).where(isNull(setupLink.userId));
  return owner;
}

async function linkedUser(orm: Orm, userId: string | null): Promise<AuthUser | null> {
  if (userId === null) {
    if (await hasUsers(orm)) throw new AppError("SETUP_LINK_INVALID");
    return null;
  }
  const [row] = await orm
    .select({ id: user.id, email: user.email, name: user.name, image: user.image })
    .from(user)
    .where(eq(user.id, userId));
  if (row === undefined) throw new AppError("SETUP_LINK_INVALID");
  return { ...row, id: UserId.parse(row.id) };
}

async function hasUsers(orm: Orm): Promise<boolean> {
  return (await orm.select({ id: user.id }).from(user).limit(1)).length > 0;
}

const isLive = (token: string) => and(eq(setupLink.tokenHash, hashSetupToken(token)), gt(setupLink.expiresAt, new Date()));
