import { z } from "zod";
import { MIN_PASSWORD_LENGTH } from "./auth.ts";

export const ChangePasswordRequest = z
  .strictObject({
    currentPassword: z.string().min(1).max(256),
    newPassword: z.string().min(MIN_PASSWORD_LENGTH).max(256),
    revokeOtherSessions: z.boolean().optional(),
  })
  .meta({
    id: "ChangePasswordRequest",
    description: "Change the signed-in user's password",
    examples: [{ currentPassword: "old-password-1234", newPassword: "new-strong-password-5678" }],
  });
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequest>;

export const SessionIdParam = z
  .object({
    sessionId: z.string().min(1).max(128),
  })
  .meta({ id: "SessionIdParam", description: "Session identifier" });

export const SessionInfo = z
  .object({
    id: z.string(),
    ipAddress: z.string().nullable(),
    userAgent: z.string().nullable(),
    createdAt: z.string(),
    expiresAt: z.string(),
    current: z.boolean(),
  })
  .meta({ id: "SessionInfo", description: "Active session belonging to the signed-in user" });
export type SessionInfo = z.infer<typeof SessionInfo>;

export const SessionsListResponse = z
  .object({
    sessions: z.array(SessionInfo),
  })
  .meta({ id: "SessionsListResponse", description: "All active sessions for the signed-in user" });
export type SessionsListResponse = z.infer<typeof SessionsListResponse>;

export const PasskeyIdParam = z
  .object({
    passkeyId: z.string().min(1).max(128),
  })
  .meta({ id: "PasskeyIdParam", description: "Passkey identifier" });

export const PasskeyInfo = z
  .object({
    id: z.string(),
    name: z.string().nullable(),
    deviceType: z.string(),
    backedUp: z.boolean(),
    createdAt: z.string(),
  })
  .meta({ id: "PasskeyInfo", description: "Registered WebAuthn passkey" });
export type PasskeyInfo = z.infer<typeof PasskeyInfo>;

export const PasskeysListResponse = z
  .object({
    passkeys: z.array(PasskeyInfo),
  })
  .meta({ id: "PasskeysListResponse", description: "All passkeys registered by the signed-in user" });
export type PasskeysListResponse = z.infer<typeof PasskeysListResponse>;

export const PasskeyRegisterOptionsRequest = z
  .strictObject({
    name: z.string().trim().min(1).max(80).optional(),
  })
  .meta({ id: "PasskeyRegisterOptionsRequest", description: "Optional label for the new passkey" });

export const RenamePasskeyRequest = z
  .strictObject({
    name: z.string().trim().min(1).max(80),
  })
  .meta({ id: "RenamePasskeyRequest", description: "New display name for a passkey" });
export type RenamePasskeyRequest = z.infer<typeof RenamePasskeyRequest>;

export const TwoFactorPasswordRequest = z
  .strictObject({
    password: z.string().max(256).optional(),
  })
  .meta({ id: "TwoFactorPasswordRequest", description: "Current password (optional for passwordless accounts)" });

export const TwoFactorEnableResponse = z
  .object({
    totpURI: z.string(),
    backupCodes: z.array(z.string()),
  })
  .meta({ id: "TwoFactorEnableResponse", description: "TOTP provisioning URI and single-use backup codes" });
export type TwoFactorEnableResponse = z.infer<typeof TwoFactorEnableResponse>;

export const TwoFactorVerifySetupRequest = z
  .strictObject({
    code: z.string().trim().min(6).max(16),
  })
  .meta({ id: "TwoFactorVerifySetupRequest", description: "6-digit TOTP code confirming authenticator setup" });

export const BackupCodesResponse = z
  .object({
    backupCodes: z.array(z.string()),
  })
  .meta({ id: "BackupCodesResponse", description: "Freshly generated single-use backup codes" });
export type BackupCodesResponse = z.infer<typeof BackupCodesResponse>;
