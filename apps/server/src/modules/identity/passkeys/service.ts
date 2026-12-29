import type { Passkey, PasskeyId, UserId } from "@tn/core/contracts";
import type { Db } from "../../../db/client.ts";
import { runInTx, type WriteTx } from "../../../db/tx.ts";
import { AppError } from "../../../errors.ts";
import type { Auth } from "../../../infra/auth/port.ts";
import { deletePasskey, hasGoogleAccount, listPasskeys, lockUser, renamePasskey, type StoredPasskey } from "./repo.ts";

export interface PasskeyDeps {
  db: Db;
  auth: Pick<Auth, "passkeys" | "capabilities">;
}

/** The signed-in user's own passkeys. Callers verify the session first */
export function createPasskeyService({ db, auth }: PasskeyDeps) {
  const isUsable = (passkey: StoredPasskey): boolean => passkey.host === auth.passkeys?.rpId;
  const toPasskey = (passkey: StoredPasskey): Passkey => ({
    ...passkey,
    createdAt: passkey.createdAt.toISOString(),
    usable: isUsable(passkey),
  });

  /** Refuses to leave the user without a way to sign in on this server as it is set up now */
  async function assertWayIn(conn: WriteTx, userId: UserId, remaining: StoredPasskey[]): Promise<void> {
    if (remaining.some(isUsable)) return;
    // Without Google sign-in on this server, a linked Google account opens nothing
    if (auth.capabilities.google && (await hasGoogleAccount(conn, userId))) return;
    throw new AppError("LAST_SIGN_IN_METHOD");
  }

  return {
    list: async (userId: UserId): Promise<Passkey[]> => (await listPasskeys(db, userId)).map(toPasskey),

    async rename(userId: UserId, change: { id: PasskeyId; name: string }): Promise<Passkey> {
      const renamed = await renamePasskey(db, userId, change);
      if (renamed === null) throw new AppError("NOT_FOUND");
      return toPasskey(renamed);
    },

    async remove(userId: UserId, id: PasskeyId): Promise<void> {
      await runInTx(db.pool, async (tx) => {
        await lockUser(tx, userId);
        if (!(await deletePasskey(tx, userId, id))) throw new AppError("NOT_FOUND");
        await assertWayIn(tx, userId, await listPasskeys(tx, userId));
      });
    },
  };
}

export type PasskeyService = ReturnType<typeof createPasskeyService>;
