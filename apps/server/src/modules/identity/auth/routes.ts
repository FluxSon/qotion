import {
  AuthSignInResponse,
  EmailSignInRequest,
  EmailSignUpRequest,
  EmptyBody,
  MAX_DEVICE_ACCOUNTS,
  PasskeyOptionsResponse,
  PasskeyVerifyRequest,
  VerifyTwoFactorLoginRequest,
} from "@tn/core/contracts";
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { AppError } from "../../../errors.ts";
import { routeSchema } from "../../../http/route-doc.ts";
import type { Auth, AuthUser } from "../../../infra/auth/port.ts";
import { copySetCookie, toWebHeaders } from "../http-adapters.ts";

const AUTH_RATE_LIMIT = { bucket: "auth", max: 20, windowMs: 60_000, keyBy: "ip" } as const;
const EXAMPLE_USER_ID = "01950000-0000-7000-8000-000000000001";

async function deviceIsFull(auth: Auth, req: FastifyRequest): Promise<boolean> {
  return (await auth.listAccounts(toWebHeaders(req.headers))).length >= MAX_DEVICE_ACCOUNTS;
}

function mergeCookieHeader(base: Headers, setCookie: Headers): Headers {
  const map = new Map<string, string>();
  const existing = base.get("cookie");
  if (existing) {
    for (const part of existing.split(";")) {
      const idx = part.indexOf("=");
      if (idx > 0) map.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
    }
  }
  for (const line of setCookie.getSetCookie()) {
    const pair = line.split(";")[0]?.trim() ?? "";
    const idx = pair.indexOf("=");
    if (idx <= 0) continue;
    const name = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (val === "" || /max-age=0/i.test(line)) map.delete(name);
    else map.set(name, val);
  }
  const next = new Headers(base);
  const serialized = [...map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  if (serialized) next.set("cookie", serialized);
  return next;
}

async function finalizeSignIn(opts: {
  auth: Auth;
  req: FastifyRequest;
  reply: FastifyReply;
  user: AuthUser;
  setCookie: Headers;
  created: boolean;
}) {
  copySetCookie(opts.setCookie, opts.reply);
  const merged = mergeCookieHeader(toWebHeaders(opts.req.headers), opts.setCookie);
  const accounts = await opts.auth.listAccounts(merged);
  const match = accounts.findLast((a) => a.user.id === opts.user.id);
  const accountIndex = match !== undefined ? match.index : Math.max(0, accounts.length - 1);
  return { twoFactorRequired: false, accountIndex, userId: opts.user.id, created: opts.created };
}

function signUpRoute(app: FastifyInstance, auth: Auth): void {
  app.withTypeProvider<ZodTypeProvider>().post(
    "/api/v1/accounts/sign-up",
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: routeSchema({
        operationId: "signUpEmail",
        summary: "Register a new account with email and password",
        description: "Creates an account. The first user on an empty instance becomes admin; subsequent public sign-ups obey ALLOW_PUBLIC_SIGNUP / SIGNUP_MODE.",
        tags: ["accounts"],
        auth: "device",
        body: EmailSignUpRequest,
        response: {
          status: 201,
          schema: AuthSignInResponse,
          description: "Account created and signed in",
          example: { twoFactorRequired: false, accountIndex: 0, userId: EXAMPLE_USER_ID, created: true },
        },
        errors: ["VALIDATION_FAILED", "SIGNUP_CLOSED", "CONFLICT", "ACCOUNT_LIMIT", "RATE_LIMITED"],
      }),
    },
    async (req, reply) => {
      if (await deviceIsFull(auth, req)) throw new AppError("ACCOUNT_LIMIT");
      const res = await auth.signUpEmail(toWebHeaders(req.headers), req.body);
      reply.code(201);
      return finalizeSignIn({ auth, req, reply, user: res.user, setCookie: res.setCookie, created: true });
    },
  );
}

function signInRoute(app: FastifyInstance, auth: Auth): void {
  app.withTypeProvider<ZodTypeProvider>().post(
    "/api/v1/accounts/sign-in",
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: routeSchema({
        operationId: "signInEmail",
        summary: "Sign in with email and password",
        description: "Signs in using email and password. Returns twoFactorRequired: true if the user must complete a TOTP or backup code challenge.",
        tags: ["accounts"],
        auth: "device",
        body: EmailSignInRequest,
        response: {
          status: 200,
          schema: AuthSignInResponse,
          description: "Signed in or 2FA challenge required",
          example: { twoFactorRequired: false, accountIndex: 0, userId: EXAMPLE_USER_ID, created: false },
        },
        errors: ["UNAUTHENTICATED", "FORBIDDEN", "ACCOUNT_LIMIT", "RATE_LIMITED"],
      }),
    },
    async (req, reply) => {
      if (await deviceIsFull(auth, req)) throw new AppError("ACCOUNT_LIMIT");
      const res = await auth.signInEmail(toWebHeaders(req.headers), req.body);
      if (res.twoFactorRequired || !res.user) {
        copySetCookie(res.setCookie, reply);
        return { twoFactorRequired: true };
      }
      return finalizeSignIn({ auth, req, reply, user: res.user, setCookie: res.setCookie, created: false });
    },
  );
}

function verifyTwoFactorRoute(app: FastifyInstance, auth: Auth): void {
  app.withTypeProvider<ZodTypeProvider>().post(
    "/api/v1/accounts/two-factor/verify",
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: routeSchema({
        operationId: "verifyTwoFactorLogin",
        summary: "Complete a two-factor sign-in challenge",
        description: "Verifies a 6-digit TOTP code or single-use backup code during sign-in.",
        tags: ["accounts"],
        auth: "device",
        body: VerifyTwoFactorLoginRequest,
        response: {
          status: 200,
          schema: AuthSignInResponse,
          description: "Two-factor challenge succeeded",
          example: { twoFactorRequired: false, accountIndex: 0, userId: EXAMPLE_USER_ID, created: false },
        },
        errors: ["UNAUTHENTICATED", "VALIDATION_FAILED", "RATE_LIMITED"],
      }),
    },
    async (req, reply) => {
      if (await deviceIsFull(auth, req)) throw new AppError("ACCOUNT_LIMIT");
      const res = await auth.verifyTwoFactorLogin(toWebHeaders(req.headers), req.body);
      return finalizeSignIn({ auth, req, reply, user: res.user, setCookie: res.setCookie, created: false });
    },
  );
}

function passkeyAuthRoutes(app: FastifyInstance, auth: Auth): void {
  app.withTypeProvider<ZodTypeProvider>().post(
    "/api/v1/accounts/passkey/options",
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: routeSchema({
        operationId: "passkeyAuthOptions",
        summary: "Generate WebAuthn passkey sign-in options",
        description: "Issues a WebAuthn authentication challenge and sets the challenge cookie.",
        tags: ["accounts"],
        auth: "device",
        body: EmptyBody,
        response: {
          status: 200,
          schema: PasskeyOptionsResponse,
          description: "PublicKeyCredentialRequestOptions JSON",
          example: { options: {} },
        },
        errors: ["RATE_LIMITED"],
      }),
    },
    async (req, reply) => {
      const res = await auth.passkeyAuthOptions(toWebHeaders(req.headers));
      copySetCookie(res.setCookie, reply);
      return { options: res.options };
    },
  );

  app.withTypeProvider<ZodTypeProvider>().post(
    "/api/v1/accounts/passkey/verify",
    {
      config: { rateLimit: AUTH_RATE_LIMIT },
      schema: routeSchema({
        operationId: "passkeyAuthVerify",
        summary: "Verify a WebAuthn passkey sign-in assertion",
        description: "Verifies the browser's WebAuthn assertion and creates a session cookie.",
        tags: ["accounts"],
        auth: "device",
        body: PasskeyVerifyRequest,
        response: {
          status: 200,
          schema: AuthSignInResponse,
          description: "Passkey sign-in succeeded",
          example: { twoFactorRequired: false, accountIndex: 0, userId: EXAMPLE_USER_ID, created: false },
        },
        errors: ["UNAUTHENTICATED", "VALIDATION_FAILED", "ACCOUNT_LIMIT", "RATE_LIMITED"],
      }),
    },
    async (req, reply) => {
      if (await deviceIsFull(auth, req)) throw new AppError("ACCOUNT_LIMIT");
      const res = await auth.passkeyAuthVerify(toWebHeaders(req.headers), { response: req.body.response });
      return finalizeSignIn({ auth, req, reply, user: res.user, setCookie: res.setCookie, created: false });
    },
  );
}

export function authRoutes(auth: Auth): FastifyPluginAsync {
  return async (app) => {
    signUpRoute(app, auth);
    signInRoute(app, auth);
    verifyTwoFactorRoute(app, auth);
    passkeyAuthRoutes(app, auth);
  };
}
