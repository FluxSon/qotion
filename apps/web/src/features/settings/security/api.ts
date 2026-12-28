import {
  BackupCodesResponse,
  PasskeyInfo,
  PasskeyOptionsResponse,
  PasskeysListResponse,
  SessionsListResponse,
  TwoFactorEnableResponse,
  type UserId,
} from "@tn/core/contracts";
import { api, type ResponseSchema } from "../../../common/api/index.ts";

const EmptyResponse: ResponseSchema<void> = { parse: () => undefined };

export type Pin = { account: number; userId: UserId };

export const securityApi = {
  changePassword(pin: Pin, body: { currentPassword: string; newPassword: string; revokeOtherSessions?: boolean }) {
    return api().client.send("POST", "/api/v1/me/security/password", body, EmptyResponse, pin);
  },
  listSessions(pin: Pin) {
    return api().client.get("/api/v1/me/security/sessions", SessionsListResponse, pin);
  },
  revokeSession(pin: Pin, sessionId: string) {
    return api().client.send("DELETE", `/api/v1/me/security/sessions/${encodeURIComponent(sessionId)}`, undefined, EmptyResponse, pin);
  },
  listPasskeys(pin: Pin) {
    return api().client.get("/api/v1/me/security/passkeys", PasskeysListResponse, pin);
  },
  passkeyRegisterOptions(pin: Pin, name?: string) {
    return api().client.send("POST", "/api/v1/me/security/passkeys/options", name ? { name } : {}, PasskeyOptionsResponse, pin);
  },
  passkeyRegisterVerify(pin: Pin, body: { response: Record<string, unknown>; name?: string }) {
    return api().client.send("POST", "/api/v1/me/security/passkeys/verify", body, PasskeyInfo, pin);
  },
  renamePasskey(pin: Pin, input: { id: string; name: string }) {
    return api().client.send("PATCH", `/api/v1/me/security/passkeys/${encodeURIComponent(input.id)}`, { name: input.name }, PasskeyInfo, pin);
  },
  deletePasskey(pin: Pin, id: string) {
    return api().client.send("DELETE", `/api/v1/me/security/passkeys/${encodeURIComponent(id)}`, undefined, EmptyResponse, pin);
  },
  enableTwoFactor(pin: Pin, password?: string) {
    return api().client.send("POST", "/api/v1/me/security/two-factor/enable", password ? { password } : {}, TwoFactorEnableResponse, pin);
  },
  verifyTwoFactorSetup(pin: Pin, code: string) {
    return api().client.send("POST", "/api/v1/me/security/two-factor/verify", { code }, EmptyResponse, pin);
  },
  disableTwoFactor(pin: Pin, password?: string) {
    return api().client.send("POST", "/api/v1/me/security/two-factor/disable", password ? { password } : {}, EmptyResponse, pin);
  },
  regenerateBackupCodes(pin: Pin, password?: string) {
    return api().client.send("POST", "/api/v1/me/security/two-factor/backup-codes", password ? { password } : {}, BackupCodesResponse, pin);
  },
};
