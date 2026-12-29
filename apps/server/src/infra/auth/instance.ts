import { AsyncLocalStorage } from "node:async_hooks";
import { mcp } from "@better-auth/mcp";
import { passkey } from "@better-auth/passkey";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { admin, jwt, multiSession, twoFactor } from "better-auth/plugins";
import { count } from "drizzle-orm";
import { MAX_DEVICE_ACCOUNTS, UserId } from "@tn/core/contracts";
import type { Db } from "../../db/client.ts";
import { AppError } from "../../errors.ts";
import type { SignupMode } from "../../env.ts";
import { isLocalAppUrl } from "../../env-exposure.ts";
import * as identityTables from "../../modules/identity/tables.ts";
import { createAdminUserOps, extractUserIdFromSignup } from "./auth-admin.ts";
import { createEmailAuthOps } from "./auth-email.ts";
import { callBa, headersForSessionToken, type BaCallContext } from "./auth-helpers.ts";
import { createPasskeyOps } from "./auth-passkey.ts";
import { makeBootstrapMutex, makeRegistrationOps, resolveEffectiveSignupMode } from "./auth-settings.ts";
import { createTwoFactorOps } from "./auth-two-factor.ts";
import { SESSION_EXPIRES_IN_SECONDS, cookieConfig, deviceCookieHeader, sessionCookieName, useSecureCookieAttributes } from "./cookies.ts";
import { buildOAuthMetadataFetcher, createOAuthOps, dcrBeforeHook, type OAuthBackend } from "./oauth.ts";
import type { Auth, AuthOAuth, AuthUser, ConsentResolver, SignupGate } from "./port.ts";
import { createSessionApi, toAuthUser, type RawBaUser, type SessionBackend } from "./session.ts";
import { signupDecision } from "./signup.ts";

export interface CreateAuthOptions {
  db: Pick<Db, "orm">;
  appUrl: string;
  betterAuthUrl?: string;
  trustedOrigins?: string[];
  allowPublicSignup?: boolean;
  secret: string;
  isProduction: boolean;
  google: { clientId: string; clientSecret: string } | null;
  signupMode: SignupMode;
  newId: () => string;
  extraPlugins?: BetterAuthPlugin[];
  testAuth: boolean;
  oauth?: { enabled: boolean };
}

interface HookState {
  gate: SignupGate | null;
  userCreated: ((u: AuthUser) => Promise<void>)[];
  sessionRevoked: ((e: { userId: UserId; sessionId: string }) => Promise<void>)[];
  adminBypass: AsyncLocalStorage<boolean>;
  suppressSessionRevoked: AsyncLocalStorage<boolean>;
  withBootstrapLock: <T>(fn: () => Promise<T>) => Promise<T>;
}

async function hasAnyUserRow(db: Pick<Db, "orm">): Promise<boolean> {
  const [row] = await db.orm.select({ total: count() }).from(identityTables.user);
  return Number(row?.total ?? 0) > 0;
}

function buildHooks(opts: CreateAuthOptions, state: HookState) {
  return {
    user: {
      create: {
        before: async (user: { email: string; emailVerified?: boolean; role?: string | null }, ctx?: { path?: string } | null) =>
          state.withBootstrapLock(async () => {
            if (!(await hasAnyUserRow(opts.db))) return { data: { ...user, role: "admin" } };
            if (state.adminBypass.getStore() === true) return { data: user };
            const mode = await resolveEffectiveSignupMode(opts.db, opts.signupMode);
            const allowed = await signupDecision(mode, user.email, {
              verified: user.emailVerified === true,
              gate: state.gate,
              allowUnverified: ctx?.path === "/sign-up/email",
            });
            if (!allowed) throw new APIError("FORBIDDEN", { code: "SIGNUP_CLOSED", message: "Sign-up is closed" });
            return { data: user };
          }),
        after: async (user: RawBaUser) => {
          const u = toAuthUser(user);
          for (const fn of state.userCreated) await fn(u);
        },
      },
    },
    session: {
      delete: {
        after: async (session: { id: string; userId: string }) => {
          if (state.suppressSessionRevoked.getStore() === true) return;
          const e = { userId: UserId.parse(session.userId), sessionId: session.id };
          for (const fn of state.sessionRevoked) await fn(e);
        },
      },
    },
  };
}

function buildMcpPlugin(appUrl: string, resolveClaim: () => ConsentResolver) {
  return mcp({
    resource: `${appUrl}/mcp`,
    loginPage: "/sign-in",
    consentPage: "/oauth/consent",
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: true,
    clientRegistrationDefaultApplicationType: "infer",
    grantTypes: ["authorization_code", "refresh_token"],
    accessTokenExpiresIn: 900,
    refreshTokenReuseInterval: 0,
    advertisedMetadata: { token_endpoint_auth_methods_supported: ["none"] },
    extensions: [
      {
        claims: {
          accessToken: async ({ user, client }) => {
            if (!user?.id || !client?.clientId) throw new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: "missing user or client" });
            return { consent_id: await resolveClaim()(UserId.parse(user.id), client.clientId) };
          },
        },
      },
    ],
  });
}

function makeBaseAuthConfig(opts: CreateAuthOptions, state: HookState) {
  const baseUrl = opts.betterAuthUrl ?? opts.appUrl;
  const trustedOrigins = [...new Set(opts.trustedOrigins ?? [new URL(opts.appUrl).origin, new URL(baseUrl).origin])];
  return {
    appName: "Qotion",
    baseURL: baseUrl,
    basePath: "/api/auth",
    secret: opts.secret,
    database: drizzleAdapter(opts.db.orm, { provider: "pg", schema: identityTables }),
    emailAndPassword: { enabled: true, minPasswordLength: 12, autoSignIn: true },
    account: { accountLinking: { enabled: false } },
    session: { cookieCache: { enabled: false }, expiresIn: SESSION_EXPIRES_IN_SECONDS },
    // Fastify's rateLimitPlugin enforces per-IP limits with trustProxy; BA sees no client IP in-process.
    rateLimit: { enabled: false },
    socialProviders: opts.google ? { google: opts.google } : {},
    trustedOrigins,
    advanced: { database: { generateId: () => opts.newId() }, ...cookieConfig(opts.isProduction, baseUrl) },
    databaseHooks: buildHooks(opts, state),
  };
}

function mcpAsPlugin(p: ReturnType<typeof mcp>): Omit<ReturnType<typeof mcp>, "init"> & { init?: BetterAuthPlugin["init"] };
function mcpAsPlugin(p: unknown): unknown {
  return p;
}

function makeOAuthBa(opts: CreateAuthOptions, state: HookState, resolveClaim: () => ConsentResolver) {
  const baseUrl = opts.betterAuthUrl ?? opts.appUrl;
  const trustedOrigins = [...new Set(opts.trustedOrigins ?? [new URL(opts.appUrl).origin, new URL(baseUrl).origin])];
  return betterAuth({
    ...makeBaseAuthConfig(opts, state),
    hooks: { before: dcrBeforeHook() },
    plugins: [
      multiSession({ maximumSessions: MAX_DEVICE_ACCOUNTS }),
      passkey({ rpID: new URL(baseUrl).hostname, rpName: "Qotion", origin: trustedOrigins }),
      twoFactor({ issuer: "Qotion", allowPasswordless: true }),
      admin({ defaultRole: "user", adminRoles: ["admin"] }),
      jwt(),
      mcpAsPlugin(buildMcpPlugin(opts.appUrl, resolveClaim)),
      ...(opts.extraPlugins ?? []),
    ],
  });
}

function makePlainBa(opts: CreateAuthOptions, state: HookState) {
  const baseUrl = opts.betterAuthUrl ?? opts.appUrl;
  const trustedOrigins = [...new Set(opts.trustedOrigins ?? [new URL(opts.appUrl).origin, new URL(baseUrl).origin])];
  return betterAuth({
    ...makeBaseAuthConfig(opts, state),
    plugins: [
      multiSession({ maximumSessions: MAX_DEVICE_ACCOUNTS }),
      passkey({ rpID: new URL(baseUrl).hostname, rpName: "Qotion", origin: trustedOrigins }),
      twoFactor({ issuer: "Qotion", allowPasswordless: true }),
      admin({ defaultRole: "user", adminRoles: ["admin"] }),
      ...(opts.extraPlugins ?? []),
    ],
  });
}

type SessionBetterAuth = {
  api: {
    listDeviceSessions(i: { headers: Headers }): Promise<Array<{ session: { id: string; userId: string; createdAt: Date | string }; user: RawBaUser }>>;
    signInSocial(i: { headers: Headers; body: { provider: "google"; disableRedirect: boolean; callbackURL?: string }; returnHeaders: true }): Promise<{ response: { url?: string }; headers: Headers }>;
  };
  $context: Promise<{
    adapter: { findOne<T>(q: { model: string; where: Array<{ field: string; value: string }> }): Promise<T | null> };
    internalAdapter: { deleteSession(token: string): Promise<void> };
  }>;
};

function createBackend(ba: SessionBetterAuth, cookieName: string): SessionBackend {
  return {
    async listDeviceSessions(headers) {
      const cookie = deviceCookieHeader(headers.get("cookie"), cookieName);
      const scoped = new Headers(headers);
      if (cookie === "") scoped.delete("cookie");
      else scoped.set("cookie", cookie);
      return ba.api.listDeviceSessions({ headers: scoped });
    },
    async findSession(sessionId) {
      const ctx = await ba.$context;
      const row = await ctx.adapter.findOne<{ token: string; expiresAt: Date | string }>({ model: "session", where: [{ field: "id", value: sessionId }] });
      return row ? { token: row.token, expiresAt: new Date(row.expiresAt) } : null;
    },
    async deleteSessionByToken(token) {
      await (await ba.$context).internalAdapter.deleteSession(token);
    },
    async signInSocial(headers, body) {
      const res = await ba.api.signInSocial({ headers, body: { provider: "google", disableRedirect: true, ...body }, returnHeaders: true });
      return { url: res.response.url ?? "", setCookie: res.headers };
    },
  };
}

const CALLBACK_PATH = "/api/auth/callback/google";
const OAUTH_ALLOWED_ROUTES = new Set([
  "POST /api/auth/oauth2/register",
  "GET /api/auth/oauth2/authorize",
  "POST /api/auth/oauth2/token",
  "GET /.well-known/oauth-protected-resource",
  "GET /.well-known/oauth-protected-resource/mcp",
]);

function isHandleAllowed(request: Request, extraPrefixes: readonly string[], oauthEnabled: boolean): boolean {
  const { pathname } = new URL(request.url);
  if (request.method === "GET" && pathname === CALLBACK_PATH) return true;
  if (oauthEnabled && OAUTH_ALLOWED_ROUTES.has(`${request.method.toUpperCase()} ${pathname}`)) return true;
  return request.method === "POST" && extraPrefixes.some((prefix) => pathname.startsWith(prefix));
}

function isMcpResourceSupported(appUrl: string): boolean {
  const url = new URL(appUrl);
  return url.protocol === "https:" || (url.protocol === "http:" && isLocalAppUrl(appUrl));
}

function makeOAuthBackend(ba: ReturnType<typeof makeOAuthBa>): OAuthBackend {
  return {
    getJwks: () => ba.api.getJwks({}),
    oauth2Consent: (i) => ba.api.oauth2Consent(i),
    getSessionUserId: async (headers) => {
      const s = await ba.api.getSession({ headers });
      return typeof s?.user?.id === "string" ? s.user.id : null;
    },
    authServerMetadata: buildOAuthMetadataFetcher(ba),
  };
}

function makeHeadersForSession(backend: SessionBackend, cookieName: string) {
  return async (headers: Headers, sessionId: string): Promise<Headers> => {
    const row = await backend.findSession(sessionId);
    if (!row) throw new AppError("ACCOUNT_NOT_SIGNED_IN");
    const targetName = `${cookieName}_multi-${row.token.toLowerCase()}`;
    const match = (headers.get("cookie") ?? "").split(";").map((p) => p.trim()).find((p) => p.startsWith(`${targetName}=`));
    if (!match) throw new AppError("ACCOUNT_NOT_SIGNED_IN");
    return headersForSessionToken(headers, cookieName, match.slice(targetName.length + 1));
  };
}

function makeOps(opts: CreateAuthOptions, state: HookState, callCtx: BaCallContext) {
  return {
    ...createEmailAuthOps(callCtx),
    ...createPasskeyOps(callCtx, opts.db),
    ...createTwoFactorOps(callCtx, (fn) => state.suppressSessionRevoked.run(true, fn)),
    ...createAdminUserOps({
      db: opts.db,
      ctx: callCtx,
      runAsAdmin: (fn) => state.adminBypass.run(true, fn),
      onSessionRevoked: async (e) => {
        for (const fn of state.sessionRevoked) await fn(e);
      },
      signUpWithPassword: async (body) => {
        const res = await callBa(callCtx, {
          method: "POST",
          path: "/api/auth/sign-up/email",
          headers: new Headers({ origin: new URL(callCtx.baseUrl).origin }),
          body: { name: body.name, email: body.email, password: body.password },
        });
        return extractUserIdFromSignup(res.json);
      },
    }),
  };
}

export function createAuth(opts: CreateAuthOptions): Auth {
  const baseUrl = opts.betterAuthUrl ?? opts.appUrl;
  const state: HookState = {
    gate: null, userCreated: [], sessionRevoked: [], adminBypass: new AsyncLocalStorage(), suppressSessionRevoked: new AsyncLocalStorage(), withBootstrapLock: makeBootstrapMutex(),
  };
  const prefixes = opts.testAuth ? (opts.extraPlugins ?? []).map((p) => `/api/auth/${p.id}/`) : [];
  const oauthEnabled = opts.oauth?.enabled === true && (opts.isProduction || isMcpResourceSupported(opts.appUrl));
  let oauthOps: (AuthOAuth & { resolveConsentClaim: ConsentResolver }) | undefined;
  let ba: SessionBetterAuth & { handler(r: Request): Promise<Response> };
  if (oauthEnabled) {
    const oauthBa = makeOAuthBa(opts, state, () => {
      if (!oauthOps) throw new Error("OAuth ops not initialized");
      return oauthOps.resolveConsentClaim;
    });
    oauthOps = createOAuthOps({ db: opts.db, appUrl: opts.appUrl, secret: opts.secret, backend: makeOAuthBackend(oauthBa) });
    ba = oauthBa;
  } else {
    ba = makePlainBa(opts, state);
  }
  const cookieName = sessionCookieName(opts.isProduction, baseUrl);
  const backend = createBackend(ba, cookieName);
  const sessions = createSessionApi({ backend, google: opts.google !== null, secureCookies: useSecureCookieAttributes(opts.isProduction, baseUrl), sessionCookieName: cookieName });
  return {
    handle: async (request) => (isHandleAllowed(request, prefixes, oauthEnabled) ? ba.handler(request) : new Response("Not found", { status: 404 })),
    ...sessions,
    headersForSession: makeHeadersForSession(backend, cookieName),
    hasAnyUser: () => hasAnyUserRow(opts.db),
    ...makeRegistrationOps(opts.db, opts.allowPublicSignup ?? opts.signupMode.kind === "open"),
    ...makeOps(opts, state, { ba, baseUrl }),
    onUserCreated: (fn) => void state.userCreated.push(fn),
    onSessionRevoked: (fn) => void state.sessionRevoked.push(fn),
    setSignupGate: (fn) => { state.gate = fn; },
    capabilities: { google: opts.google !== null, testAuth: opts.testAuth, mcp: oauthEnabled, emailPassword: true, passkey: true, twoFactor: true, allowSignup: opts.allowPublicSignup ?? opts.signupMode.kind === "open" },
    sessionCookieName: cookieName,
    ...(oauthOps !== undefined ? { oauth: oauthOps } : {}),
  };
}
