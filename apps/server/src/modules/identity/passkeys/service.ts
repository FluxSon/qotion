import type { Passkey, PasskeyId, UserId } from "@tn/core/contracts";
import type { Db } from "../../../db/client.ts";
import { runInTx } from "../../../db/tx.ts";
import { AppError } from "../../../errors.ts";
import { deletePasskey, hasGoogleAccount, listPasskeys, lockUser, renamePasskey } from "./repo.ts";

export interface PasskeyDeps {
  db: Db;
  /** Whether this server offers Google sign-in: without it a linked Google account opens nothing */
  google: boolean;
}

/** The signed-in user's own passkeys. Callers verify the session first */
export function createPasskeyService(deps: PasskeyDeps) {
  return {
    list: (userId: UserId): Promise<Passkey[]> => listPasskeys(deps.db, userId),

    async rename(userId: UserId, change: { id: PasskeyId; name: string }): Promise<Passkey> {
      const renamed = await renamePasskey(deps.db, userId, change);
      if (renamed === null) throw new AppError("NOT_FOUND");
      return renamed;
    },

    /** Refuses with LAST_SIGN_IN_METHOD when nothing else would let the user back in */
    async remove(userId: UserId, id: PasskeyId): Promise<void> {
      await runInTx(deps.db.pool, async (tx) => {
        await lockUser(tx, userId);
        if (!(await deletePasskey(tx, userId, id))) throw new AppError("NOT_FOUND");
        if ((await listPasskeys(tx, userId)).length > 0) return;
        if (deps.google && (await hasGoogleAccount(tx, userId))) return;
        throw new AppError("LAST_SIGN_IN_METHOD");
      });
    },
  };
}

export type PasskeyService = ReturnType<typeof createPasskeyService>;
