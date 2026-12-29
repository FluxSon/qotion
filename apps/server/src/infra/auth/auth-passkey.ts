import { and, desc, eq } from "drizzle-orm";
import type { UserId } from "@tn/core/contracts";
import type { Db } from "../../db/client.ts";
import { AppError } from "../../errors.ts";
import { passkey as passkeyTable, session as sessionTable } from "../../modules/identity/tables.ts";
import { applySetCookiesToHeader, callBa, isRecord, parseAuthUserFromJson, type BaCallContext } from "./auth-helpers.ts";
import type { AuthUser, PasskeyRecord } from "./port.ts";
import { isUserBanned } from "./session.ts";

const passkeyCols = {
  id: passkeyTable.id,
  name: passkeyTable.name,
  deviceType: passkeyTable.deviceType,
  backedUp: passkeyTable.backedUp,
  createdAt: passkeyTable.createdAt,
};

function toPasskeyRecord(row: { id: string; name: string | null; deviceType: string; backedUp: boolean; createdAt: Date | null }): PasskeyRecord {
  return { id: row.id, name: row.name, deviceType: row.deviceType, backedUp: row.backedUp, createdAt: (row.createdAt ?? new Date(0)).toISOString() };
}

export interface PasskeyOps {
  passkeyAuthOptions(headers: Headers): Promise<{ options: Record<string, unknown>; setCookie: Headers }>;
  passkeyAuthVerify(headers: Headers, body: { response: Record<string, unknown> }): Promise<{ user: AuthUser; setCookie: Headers }>;
  listPasskeys(userId: UserId): Promise<PasskeyRecord[]>;
  passkeyRegisterOptions(headers: Headers, body: { name?: string }): Promise<{ options: Record<string, unknown>; setCookie: Headers }>;
  passkeyRegisterVerify(headers: Headers, body: { response: Record<string, unknown>; name?: string }): Promise<PasskeyRecord>;
  renamePasskey(userId: UserId, input: { id: string; name: string }): Promise<PasskeyRecord>;
  deletePasskey(userId: UserId, id: string): Promise<void>;
}

async function verifyAuthAssertion(ctx: BaCallContext, db: Pick<Db, "orm">, input: { headers: Headers; response: Record<string, unknown> }) {
  const res = await callBa(ctx, { method: "POST", path: "/api/auth/passkey/verify-authentication", headers: input.headers, body: { response: input.response } });
  const obj = isRecord(res.json) ? res.json : {};
  let userRaw = obj.user;
  if (!isRecord(userRaw)) {
    const merged = new Headers(input.headers);
    merged.set("cookie", applySetCookiesToHeader(input.headers.get("cookie"), res.headers));
    const sessionRes = await callBa(ctx, { method: "GET", path: "/api/auth/get-session", headers: merged });
    userRaw = isRecord(sessionRes.json) ? sessionRes.json.user : undefined;
  }
  if (!isRecord(userRaw)) throw new AppError("UNAUTHENTICATED", "Passkey authentication failed");
  const user = parseAuthUserFromJson(userRaw);
  const banned = userRaw.banned === true || (typeof userRaw.banExpires === "string" || userRaw.banExpires instanceof Date);
  if (banned && isUserBanned({ banned: userRaw.banned === true, banExpires: typeof userRaw.banExpires === "string" || userRaw.banExpires instanceof Date ? userRaw.banExpires : null })) {
    await db.orm.delete(sessionTable).where(eq(sessionTable.userId, user.id));
    throw new AppError("FORBIDDEN", "Account is banned");
  }
  return { user, setCookie: res.headers };
}

async function verifyRegistration(ctx: BaCallContext, db: Pick<Db, "orm">, input: { headers: Headers; response: Record<string, unknown>; name?: string }) {
  const res = await callBa(ctx, {
    method: "POST",
    path: "/api/auth/passkey/verify-registration",
    headers: input.headers,
    body: { response: input.response, ...(input.name ? { name: input.name } : {}) },
  });
  const obj = isRecord(res.json) ? res.json : {};
  const id = typeof obj.id === "string" ? obj.id : null;
  if (id === null) throw new AppError("VALIDATION_FAILED", "Passkey registration failed");
  const [row] = await db.orm.select(passkeyCols).from(passkeyTable).where(eq(passkeyTable.id, id)).limit(1);
  if (row === undefined) throw new AppError("NOT_FOUND");
  return toPasskeyRecord(row);
}

export function createPasskeyOps(ctx: BaCallContext, db: Pick<Db, "orm">): PasskeyOps {
  return {
    async passkeyAuthOptions(headers) {
      const res = await callBa(ctx, { method: "GET", path: "/api/auth/passkey/generate-authenticate-options", headers });
      if (!isRecord(res.json)) throw new AppError("INTERNAL", "Invalid passkey options");
      return { options: res.json, setCookie: res.headers };
    },
    passkeyAuthVerify: (headers, body) => verifyAuthAssertion(ctx, db, { headers, response: body.response }),
    async listPasskeys(userId) {
      const rows = await db.orm.select(passkeyCols).from(passkeyTable).where(eq(passkeyTable.userId, userId)).orderBy(desc(passkeyTable.createdAt));
      return rows.map(toPasskeyRecord);
    },
    async passkeyRegisterOptions(headers, body) {
      const qs = body.name ? `?name=${encodeURIComponent(body.name)}` : "";
      const res = await callBa(ctx, { method: "GET", path: `/api/auth/passkey/generate-register-options${qs}`, headers });
      if (!isRecord(res.json)) throw new AppError("INTERNAL", "Invalid passkey register options");
      return { options: res.json, setCookie: res.headers };
    },
    passkeyRegisterVerify: (headers, body) => verifyRegistration(ctx, db, { headers, response: body.response, name: body.name }),
    async renamePasskey(userId, input) {
      const [updated] = await db.orm.update(passkeyTable).set({ name: input.name }).where(and(eq(passkeyTable.id, input.id), eq(passkeyTable.userId, userId))).returning(passkeyCols);
      if (updated === undefined) throw new AppError("NOT_FOUND");
      return toPasskeyRecord(updated);
    },
    async deletePasskey(userId, id) {
      const deleted = await db.orm.delete(passkeyTable).where(and(eq(passkeyTable.id, id), eq(passkeyTable.userId, userId))).returning({ id: passkeyTable.id });
      if (deleted.length === 0) throw new AppError("NOT_FOUND");
    },
  };
}
