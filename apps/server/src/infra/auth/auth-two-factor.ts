import { AppError } from "../../errors.ts";
import { callBa, extractString, isRecord, type BaCallContext } from "./auth-helpers.ts";

export interface TwoFactorOps {
  enableTwoFactor(headers: Headers, password?: string): Promise<{ totpURI: string; backupCodes: string[]; setCookie: Headers }>;
  verifyTwoFactorSetup(headers: Headers, code: string): Promise<{ setCookie: Headers }>;
  disableTwoFactor(headers: Headers, password?: string): Promise<{ setCookie: Headers }>;
  generateBackupCodes(headers: Headers, password?: string): Promise<{ backupCodes: string[] }>;
}

function parseBackupCodes(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string");
}

export function createTwoFactorOps(
  ctx: BaCallContext,
  runWithSessionRotation: <T>(fn: () => Promise<T>) => Promise<T> = (fn) => fn(),
): TwoFactorOps {
  return {
    async enableTwoFactor(headers, password) {
      const res = await runWithSessionRotation(() => callBa(ctx, {
        method: "POST",
        path: "/api/auth/two-factor/enable",
        headers,
        body: { password: password ?? "", issuer: "Qotion" },
      }));
      const obj = isRecord(res.json) ? res.json : {};
      const totpURI = extractString(obj, "totpURI");
      if (!totpURI) throw new AppError("INTERNAL", "Missing TOTP URI");
      return { totpURI, backupCodes: parseBackupCodes(obj.backupCodes), setCookie: res.headers };
    },

    async verifyTwoFactorSetup(headers, code) {
      const res = await runWithSessionRotation(() => callBa(ctx, {
        method: "POST",
        path: "/api/auth/two-factor/verify-totp",
        headers,
        body: { code, trustDevice: false },
      }));
      return { setCookie: res.headers };
    },

    async disableTwoFactor(headers, password) {
      const res = await runWithSessionRotation(() => callBa(ctx, {
        method: "POST",
        path: "/api/auth/two-factor/disable",
        headers,
        body: { password: password ?? "" },
      }));
      return { setCookie: res.headers };
    },

    async generateBackupCodes(headers, password) {
      const res = await callBa(ctx, {
        method: "POST",
        path: "/api/auth/two-factor/generate-backup-codes",
        headers,
        body: { password: password ?? "" },
      });
      const obj = isRecord(res.json) ? res.json : {};
      return { backupCodes: parseBackupCodes(obj.backupCodes) };
    },
  };
}
