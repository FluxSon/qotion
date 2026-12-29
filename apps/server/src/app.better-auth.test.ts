import { createHmac } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { closeTestDb, getTestDb } from "../test/harness/db.ts";
import { TEST_SECRET_ENV } from "../test/harness/test-env.ts";
import { buildApp } from "./app.ts";
import { loadEnv } from "./env.ts";
import { newId } from "./ids.ts";

const db = getTestDb();
afterAll(closeTestDb);
const open: FastifyInstance[] = [];

function makeEnv(extra: Record<string, string | undefined> = {}) {
  return loadEnv({
    NODE_ENV: "test",
    DATABASE_URL: loadEnv().databaseUrl,
    LOG_LEVEL: "warn",
    WEB_MODE: "off",
    MAILER: "memory",
    ...TEST_SECRET_ENV,
    ...extra,
  });
}

async function createApp(extra: Record<string, string | undefined> = {}) {
  const env = makeEnv(extra);
  const app = await buildApp({
    env,
    db,
    logger: false,
    web: { mode: "off", webRoot: "", host: env.host, hmrPort: false, cacheDir: "" },
  });
  await app.ready();
  open.push(app);
  return { app, env, origin: new URL(env.appUrl).origin, host: new URL(env.appUrl).host };
}

class CookieJar {
  private readonly cookies = new Map<string, string>();
  absorb(setCookies: string | string[] | undefined): void {
    if (!setCookies) return;
    const list = Array.isArray(setCookies) ? setCookies : [setCookies];
    for (const line of list) {
      const pair = line.split(";")[0]?.trim() ?? "";
      const idx = pair.indexOf("=");
      if (idx <= 0) continue;
      const name = pair.slice(0, idx).trim();
      const val = pair.slice(idx + 1).trim();
      if (val === "" || /max-age=0/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, val);
    }
  }
  header(): string {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

function base32Decode(input: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = input.replace(/=+$/g, "").toUpperCase();
  let bits = "";
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) throw new Error(`Invalid base32 char: ${ch}`);
    bits += idx.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(Number.parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

function generateTotp(secretBase32: string, stepOffset = 0): string {
  const key = base32Decode(secretBase32);
  const counter = Math.floor(Date.now() / 30_000) + stepOffset;
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", key).update(buf).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const code =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff);
  return String(code % 1_000_000).padStart(6, "0");
}

function tag(): string {
  return newId().replaceAll("-", "").slice(-10);
}

async function req(
  ctx: { app: FastifyInstance; origin: string; host: string },
  opts: { method: "GET" | "POST" | "PATCH" | "DELETE"; url: string; jar?: CookieJar; payload?: Record<string, unknown>; pin?: { index: number; userId: string } },
) {
  const headers: Record<string, string> = { origin: ctx.origin, host: ctx.host };
  if (opts.payload !== undefined) headers["content-type"] = "application/json";
  if (opts.jar) {
    const cookie = opts.jar.header();
    if (cookie) headers.cookie = cookie;
  }
  if (opts.pin) {
    headers["x-tn-account"] = String(opts.pin.index);
    headers["x-tn-user"] = opts.pin.userId;
  }
  const res = await ctx.app.inject({
    method: opts.method,
    url: opts.url,
    headers,
    ...(opts.payload !== undefined ? { payload: opts.payload } : {}),
  });
  opts.jar?.absorb(res.headers["set-cookie"]);
  return res;
}

afterEach(async () => {
  await Promise.all(open.splice(0).map((app) => app.close()));
});

describe("Better Auth: bootstrap, signup lockdown, 2FA, passkeys, admin RBAC, MCP", () => {
  it("runs first-user admin bootstrap, locks down signup when ALLOW_PUBLIC_SIGNUP=false, and completes onboarding", async () => {
    await db.pool.query(`TRUNCATE TABLE "user" CASCADE`);
    const ctx = await createApp({ ALLOW_PUBLIC_SIGNUP: "false" });

    const metaBefore = await req(ctx, { method: "GET", url: "/api/v1/meta" });
    expect(metaBefore.statusCode).toBe(200);
    expect(metaBefore.json().capabilities.needsBootstrap).toBe(true);
    expect(metaBefore.json().capabilities.allowSignup).toBe(false);

    // Reject weak password (< 12 chars)
    const weak = await req(ctx, {
      method: "POST",
      url: "/api/v1/accounts/sign-up",
      payload: { name: "Admin", email: `admin-${tag()}@example.com`, password: "short" },
    });
    expect(weak.statusCode).toBe(400);

    // First user succeeds and gets admin role + personal workspace
    const adminJar = new CookieJar();
    const adminEmail = `admin-${tag()}@example.com`;
    const adminPass = "correct-horse-battery-staple";
    const first = await req(ctx, {
      method: "POST",
      url: "/api/v1/accounts/sign-up",
      jar: adminJar,
      payload: { name: "First Admin", email: adminEmail, password: adminPass },
    });
    expect(first.statusCode).toBe(201);
    const adminUserId = first.json().userId as string;
    const adminPin = { index: first.json().accountIndex as number, userId: adminUserId };

    const me = await req(ctx, { method: "GET", url: "/api/v1/me", jar: adminJar, pin: adminPin });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.role).toBe("admin");

    const workspaces = await req(ctx, { method: "GET", url: "/api/v1/workspaces", jar: adminJar, pin: adminPin });
    expect(workspaces.statusCode).toBe(200);
    expect(workspaces.json().workspaces.length).toBeGreaterThanOrEqual(1);

    // Second public signup is blocked
    const blocked = await req(ctx, {
      method: "POST",
      url: "/api/v1/accounts/sign-up",
      payload: { name: "Random", email: `random-${tag()}@example.com`, password: "another-strong-password-123" },
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe("SIGNUP_CLOSED");

    // Admin creates a standard user
    const userEmail = `member-${tag()}@example.com`;
    const userPass = "member-strong-password-1234";
    const created = await req(ctx, {
      method: "POST",
      url: "/api/v1/admin/users",
      jar: adminJar,
      pin: adminPin,
      payload: { name: "Member", email: userEmail, password: userPass, role: "user" },
    });
    expect(created.statusCode).toBe(201);
    const memberId = created.json().id as string;

    // Member signs in and gets 403 on admin endpoints
    const memberJar = new CookieJar();
    const memberSignIn = await req(ctx, {
      method: "POST",
      url: "/api/v1/accounts/sign-in",
      jar: memberJar,
      payload: { email: userEmail, password: userPass },
    });
    expect(memberSignIn.statusCode).toBe(200);
    const memberPin = { index: memberSignIn.json().accountIndex as number, userId: memberId };

    // Member creates a page in their personal workspace and a PAT
    const memberWs = await req(ctx, { method: "GET", url: "/api/v1/workspaces", jar: memberJar, pin: memberPin });
    expect(memberWs.statusCode).toBe(200);
    const memberWsId = memberWs.json().workspaces[0].id as string;
    const wsDetail = await req(ctx, { method: "GET", url: `/api/v1/workspaces/${memberWsId}`, jar: memberJar, pin: memberPin });
    expect(wsDetail.statusCode).toBe(200);
    const memberTeamId = wsDetail.json().teams[0].id as string;
    const memberPage = await req(ctx, {
      method: "POST",
      url: `/api/v1/workspaces/${memberWsId}/pages`,
      jar: memberJar,
      pin: memberPin,
      payload: { title: "Member page", teamId: memberTeamId, parentPageId: null, afterId: null },
    });
    expect(memberPage.statusCode).toBe(201);
    const patRes = await req(ctx, {
      method: "POST",
      url: `/api/v1/workspaces/${memberWsId}/api-tokens`,
      jar: memberJar,
      pin: memberPin,
      payload: { name: "test-pat", scope: "read_write" },
    });
    expect(patRes.statusCode).toBe(201);
    const patToken = patRes.json().token as string;

    const denied = await req(ctx, { method: "GET", url: "/api/v1/admin/users", jar: memberJar, pin: memberPin });
    expect(denied.statusCode).toBe(403);

    // Non-admin cannot read or update registration setting
    const deniedRegGet = await req(ctx, { method: "GET", url: "/api/v1/admin/settings/registration", jar: memberJar, pin: memberPin });
    expect(deniedRegGet.statusCode).toBe(403);
    const deniedRegPatch = await req(ctx, {
      method: "PATCH",
      url: "/api/v1/admin/settings/registration",
      jar: memberJar,
      pin: memberPin,
      payload: { allowPublicSignup: true },
    });
    expect(deniedRegPatch.statusCode).toBe(403);

    // Admin enables public registrations dynamically -> /meta updates & public signup succeeds
    const enableReg = await req(ctx, {
      method: "PATCH",
      url: "/api/v1/admin/settings/registration",
      jar: adminJar,
      pin: adminPin,
      payload: { allowPublicSignup: true },
    });
    expect(enableReg.statusCode).toBe(200);
    expect(enableReg.json().allowPublicSignup).toBe(true);
    const metaOpen = await req(ctx, { method: "GET", url: "/api/v1/meta" });
    expect(metaOpen.json().capabilities.allowSignup).toBe(true);
    const openSignup = await req(ctx, {
      method: "POST",
      url: "/api/v1/accounts/sign-up",
      payload: { name: "Public User", email: `public-${tag()}@example.com`, password: "public-strong-password-1234" },
    });
    expect(openSignup.statusCode).toBe(201);

    // Admin disables public registrations again -> /meta updates & public signup is blocked
    const disableReg = await req(ctx, {
      method: "PATCH",
      url: "/api/v1/admin/settings/registration",
      jar: adminJar,
      pin: adminPin,
      payload: { allowPublicSignup: false },
    });
    expect(disableReg.statusCode).toBe(200);
    expect(disableReg.json().allowPublicSignup).toBe(false);
    const metaClosed = await req(ctx, { method: "GET", url: "/api/v1/meta" });
    expect(metaClosed.json().capabilities.allowSignup).toBe(false);
    const closedAgain = await req(ctx, {
      method: "POST",
      url: "/api/v1/accounts/sign-up",
      payload: { name: "Blocked Again", email: `blocked2-${tag()}@example.com`, password: "blocked-strong-password-1234" },
    });
    expect(closedAgain.statusCode).toBe(403);
    expect(closedAgain.json().error.code).toBe("SIGNUP_CLOSED");

    // Last admin cannot be demoted, banned, or deleted
    const demoteSelf = await req(ctx, {
      method: "PATCH",
      url: `/api/v1/admin/users/${adminUserId}/role`,
      jar: adminJar,
      pin: adminPin,
      payload: { role: "user" },
    });
    expect(demoteSelf.statusCode).toBe(409);
    expect(demoteSelf.json().error.code).toBe("LAST_ADMIN");

    const banSelf = await req(ctx, {
      method: "POST",
      url: `/api/v1/admin/users/${adminUserId}/ban`,
      jar: adminJar,
      pin: adminPin,
      payload: {},
    });
    expect(banSelf.statusCode).toBe(409);
    expect(banSelf.json().error.code).toBe("LAST_ADMIN");

    // Admin bans member -> member's session stops working
    const banned = await req(ctx, {
      method: "POST",
      url: `/api/v1/admin/users/${memberId}/ban`,
      jar: adminJar,
      pin: adminPin,
      payload: { reason: "test" },
    });
    expect(banned.statusCode).toBe(200);
    const memberAfterBan = await req(ctx, { method: "GET", url: "/api/v1/me", jar: memberJar, pin: memberPin });
    expect(memberAfterBan.statusCode).toBe(401);

    // Banned user's PAT is immediately rejected on /mcp
    const mcpBanned = await ctx.app.inject({
      method: "POST",
      url: "/mcp",
      headers: {
        origin: ctx.origin,
        host: ctx.host,
        authorization: `Bearer ${patToken}`,
        "content-type": "application/json",
      },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/list" },
    });
    expect(mcpBanned.statusCode).toBe(401);

    // Unban and delete member cleanly
    const unbanned = await req(ctx, {
      method: "POST",
      url: `/api/v1/admin/users/${memberId}/unban`,
      jar: adminJar,
      pin: adminPin,
      payload: {},
    });
    expect(unbanned.statusCode).toBe(200);
    const deleted = await req(ctx, {
      method: "DELETE",
      url: `/api/v1/admin/users/${memberId}`,
      jar: adminJar,
      pin: adminPin,
      payload: {},
    });
    expect(deleted.statusCode).toBe(204);

    // Passkey endpoints work
    const pkAuthOpts = await req(ctx, { method: "POST", url: "/api/v1/accounts/passkey/options", payload: {} });
    expect(pkAuthOpts.statusCode).toBe(200);
    expect(pkAuthOpts.json().options.challenge).toBeTruthy();

    const pkRegOpts = await req(ctx, {
      method: "POST",
      url: "/api/v1/me/security/passkeys/options",
      jar: adminJar,
      pin: adminPin,
      payload: { name: "Test Key" },
    });
    expect(pkRegOpts.statusCode).toBe(200);
    expect(pkRegOpts.json().options.challenge).toBeTruthy();

    // TOTP 2FA enrollment + login challenge + backup code single-use
    const enableRes = await req(ctx, {
      method: "POST",
      url: "/api/v1/me/security/two-factor/enable",
      jar: adminJar,
      pin: adminPin,
      payload: { password: adminPass },
    });
    expect(enableRes.statusCode).toBe(200);
    const { totpURI, backupCodes } = enableRes.json() as { totpURI: string; backupCodes: string[] };
    expect(totpURI).toMatch(/^otpauth:\/\/totp\//);
    expect(backupCodes.length).toBeGreaterThan(0);

    const secret = new URL(totpURI).searchParams.get("secret") ?? "";
    const verifySetup = await req(ctx, {
      method: "POST",
      url: "/api/v1/me/security/two-factor/verify",
      jar: adminJar,
      pin: adminPin,
      payload: { code: generateTotp(secret) },
    });
    expect(verifySetup.statusCode).toBe(204);

    // Sign in again -> requires 2FA
    const loginJar = new CookieJar();
    const challenge = await req(ctx, {
      method: "POST",
      url: "/api/v1/accounts/sign-in",
      jar: loginJar,
      payload: { email: adminEmail, password: adminPass },
    });
    expect(challenge.statusCode).toBe(200);
    expect(challenge.json().twoFactorRequired).toBe(true);

    const wrongCode = await req(ctx, {
      method: "POST",
      url: "/api/v1/accounts/two-factor/verify",
      jar: loginJar,
      payload: { code: "000000", isBackupCode: false },
    });
    expect(wrongCode.statusCode).toBe(401);

    const backupCode = backupCodes[0] ?? "";
    const okBackup = await req(ctx, {
      method: "POST",
      url: "/api/v1/accounts/two-factor/verify",
      jar: loginJar,
      payload: { code: backupCode, isBackupCode: true },
    });
    expect(okBackup.statusCode).toBe(200);
    expect(okBackup.json().twoFactorRequired).toBe(false);

    // MCP endpoint stays protected (ignores cookies)
    const mcpUnauth = await req(ctx, {
      method: "POST",
      url: "/mcp",
      jar: loginJar,
      payload: { jsonrpc: "2.0", id: 1, method: "tools/list" },
    });
    expect(mcpUnauth.statusCode).toBe(401);
  });
});
