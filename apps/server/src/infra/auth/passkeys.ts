import { getAuthenticatorName, passkey } from "@better-auth/passkey";
import {
  MAX_DEVICE_ACCOUNTS,
  PasskeyCreationOptions,
  PasskeyRequestOptions,
  type SetupAccount,
} from "@tn/core/contracts";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError, isAPIError } from "better-auth/api";
import { multiSession } from "better-auth/plugins";
import type { Db } from "../../db/client.ts";
import { AppError } from "../../errors.ts";
import { PASSKEY_CHALLENGE_COOKIE, passkeyCookieHeader } from "./cookies.ts";
import type { AuthPasskeys, AuthUser, SetupInput } from "./port.ts";
import { toAuthUser } from "./session.ts";
import { consumeSetupLink, hashSetupToken, readSetupLink } from "./setup-links.ts";

export interface PasskeyDeps {
  db: Pick<Db, "orm">;
  appUrl: string;
  isProduction: boolean;
  baseConfig(orm: Db["orm"]): BetterAuthOptions;
  onUserCreated(user: AuthUser): Promise<void>;
}

/** Who a new passkey is for. `purpose` ties the challenge to one user or one setup link */
interface Registration {
  userId: string;
  email: string;
  name: string;
  purpose: string;
}

const forUser = (user: AuthUser): Registration => ({ userId: user.id, email: user.email, name: user.name, purpose: `user:${user.id}` });

export function createPasskeys(deps: PasskeyDeps): AuthPasskeys {
  const { orm } = deps.db;
  const signIn = passkeyAuth(deps, deps.baseConfig(orm));
  const ceremonyHeaders = (headers: Headers): Headers => {
    const scoped = new Headers(headers);
    scoped.set("cookie", passkeyCookieHeader(headers.get("cookie"), deps.isProduction));
    return scoped;
  };

  async function startRegistration(headers: Headers, registration: Registration) {
    const auth = passkeyAuth(deps, deps.baseConfig(orm), registration);
    const query = { context: registration.purpose };
    const res = await auth.api.generatePasskeyRegistrationOptions({ headers: ceremonyHeaders(headers), query, returnHeaders: true });
    return { options: PasskeyCreationOptions.parse(res.response), setCookie: res.headers };
  }

  return {
    async startSignIn(headers) {
      const res = await signIn.api.generatePasskeyAuthenticationOptions({ headers: ceremonyHeaders(headers), returnHeaders: true });
      return { options: PasskeyRequestOptions.parse(res.response), setCookie: res.headers };
    },

    async finishSignIn(headers, response) {
      const body = { response: { ...response, clientExtensionResults: {} } };
      const call = signIn.api.verifyPasskeyAuthentication({ headers: ceremonyHeaders(headers), body, returnHeaders: true });
      return (await call.catch(rejectPasskey)).headers;
    },

    startAdd: (headers, user) => startRegistration(headers, forUser(user)),

    async finishAdd(headers, user, response) {
      const auth = passkeyAuth(deps, deps.baseConfig(orm), forUser(user));
      await auth.api.verifyPasskeyRegistration({ headers: ceremonyHeaders(headers), body: { response } }).catch(rejectPasskey);
    },

    readSetupLink: (token) => readSetupLink(orm, token),

    async startSetup(headers, input) {
      const owner = await readSetupLink(orm, input.token);
      return startRegistration(headers, setupRegistration(input, owner ?? { id: "first", ...firstAccount(input) }));
    },

    async finishSetup(headers, input) {
      const { setCookie, user, created } = await orm.transaction(async (tx) => {
        const owner = await consumeSetupLink(tx, input.token);
        const config = deps.baseConfig(tx);
        const user = owner ?? (await createFirstUser(config, firstAccount(input)));
        const auth = passkeyAuth(deps, config, setupRegistration(input, user));
        const body = { response: input.response, createSession: true };
        const res = await auth.api.verifyPasskeyRegistration({ headers: ceremonyHeaders(headers), body, returnHeaders: true }).catch(rejectPasskey);
        return { setCookie: res.headers, user, created: owner === null };
      });
      if (created) await deps.onUserCreated(user);
      return setCookie;
    },
  };
}

/** One instance per ceremony: the options carry who it is for, and `config` which transaction it writes in */
function passkeyAuth(deps: PasskeyDeps, config: BetterAuthOptions, registration?: Registration) {
  const { origin, hostname } = new URL(deps.appUrl);
  return betterAuth({
    ...config,
    plugins: [
      multiSession({ maximumSessions: MAX_DEVICE_ACCOUNTS }),
      passkey({
        rpID: hostname,
        rpName: "Qotion",
        origin,
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
        advanced: { webAuthnChallengeCookie: PASSKEY_CHALLENGE_COOKIE },
        ...(registration === undefined ? {} : { registration: registrationOptions(registration) }),
      }),
    ],
  });
}

function registrationOptions({ userId, email, name, purpose }: Registration) {
  return {
    // The caller has checked the session or the setup link; Better Auth sees neither
    requireSession: false,
    resolveUser: () => ({ id: userId, name: email, displayName: name }),
    afterVerification: (done: { context?: string | null; verification: { registrationInfo?: { aaguid: string } } }) => {
      if (done.context !== purpose) throw new APIError("BAD_REQUEST", { code: "WRONG_PURPOSE" });
      return { userId, name: getAuthenticatorName(done.verification.registrationInfo?.aaguid) ?? "Passkey" };
    },
  };
}

function setupRegistration(input: SetupInput, user: { id: string; email: string; name: string }): Registration {
  return { userId: user.id, email: user.email, name: user.name, purpose: `setup:${hashSetupToken(input.token)}` };
}

function firstAccount(input: SetupInput): SetupAccount {
  if (input.account === undefined) throw new AppError("VALIDATION_FAILED", "The first account needs a name and an email");
  return input.account;
}

/** Skips SIGNUP_MODE on purpose: only someone who can read the server's log or run its CLI has the link */
async function createFirstUser(config: BetterAuthOptions, account: SetupAccount): Promise<AuthUser> {
  const { internalAdapter } = await betterAuth({ ...config, databaseHooks: {} }).$context;
  return toAuthUser(await internalAdapter.createUser({ ...account, emailVerified: false }, { method: "passkey" }));
}

function rejectPasskey(err: unknown): never {
  if (!isAPIError(err)) throw err;
  throw new AppError(err.body?.code === "PASSKEY_NOT_FOUND" ? "PASSKEY_UNKNOWN" : "PASSKEY_REJECTED");
}
