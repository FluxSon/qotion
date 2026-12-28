import type { Db } from "../../../db/client.ts";
import type { Env } from "../../../env.ts";
import { supportsPasskeys } from "../../../env-exposure.ts";
import { issueSetupLink } from "../../../infra/auth/setup-links.ts";
import { findUserByEmail } from "../users.ts";

interface SetupLinkDeps {
  env: Pick<Env, "appUrl">;
  db: Db;
  now: () => Date;
}

/** The first-account link for the server log; null once an account exists or when passkeys cannot work here */
export async function firstAccountLink({ env, db, now }: SetupLinkDeps): Promise<string | null> {
  return supportsPasskeys(env.appUrl) ? issueSetupLink(db, { appUrl: env.appUrl, userId: null, now: now() }) : null;
}

export async function requestSetupLink(deps: SetupLinkDeps, email: string | undefined): Promise<string> {
  const { env, db, now } = deps;
  if (!supportsPasskeys(env.appUrl)) {
    throw new Error(`Passkeys need a host name in APP_URL, over https or on localhost (it is ${env.appUrl})`);
  }
  if (email === undefined) {
    const link = await firstAccountLink(deps);
    if (link === null) throw new Error("An account already exists. Pass --email <address> to add a passkey to it");
    return link;
  }
  const user = await findUserByEmail(db, email);
  const link = user === null ? null : await issueSetupLink(db, { appUrl: env.appUrl, userId: user.id, now: now() });
  if (link === null) throw new Error(`No account has the email ${email}`);
  return link;
}
