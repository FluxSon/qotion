import { eq } from "drizzle-orm";
import type { UserId } from "@tn/core/contracts";
import type { Db } from "../../db/client.ts";
import type { SignupMode } from "../../env.ts";
import * as identityTables from "../../modules/identity/tables.ts";

export async function readRegistrationOverride(db: Pick<Db, "orm">): Promise<boolean | null> {
  const [row] = await db.orm
    .select({ allowPublicSignup: identityTables.authSettings.allowPublicSignup })
    .from(identityTables.authSettings)
    .where(eq(identityTables.authSettings.id, 1))
    .limit(1);
  return row?.allowPublicSignup ?? null;
}

export async function resolveEffectiveSignupMode(db: Pick<Db, "orm">, fallback: SignupMode): Promise<SignupMode> {
  const override = await readRegistrationOverride(db);
  if (override === true) return { kind: "open" };
  if (override === false) return { kind: "invite-only" };
  return fallback;
}

export function makeRegistrationOps(db: Pick<Db, "orm">, envDefault: boolean) {
  return {
    getAllowPublicSignup: async () => (await readRegistrationOverride(db)) ?? envDefault,
    setAllowPublicSignup: async (allow: boolean, updatedBy: UserId) => {
      const now = new Date();
      await db.orm
        .insert(identityTables.authSettings)
        .values({ id: 1, allowPublicSignup: allow, updatedAt: now, updatedBy })
        .onConflictDoUpdate({
          target: identityTables.authSettings.id,
          set: { allowPublicSignup: allow, updatedAt: now, updatedBy },
        });
      return { allowPublicSignup: allow };
    },
  };
}
