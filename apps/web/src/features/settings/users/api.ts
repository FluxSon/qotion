import {
  AdminUsersListResponse,
  AdminUserSummary,
  RegistrationSettingsResponse,
  type UserId,
  type UserRole,
} from "@tn/core/contracts";
import { api, type ResponseSchema } from "../../../common/api/index.ts";

const EmptyResponse: ResponseSchema<void> = { parse: () => undefined };
export type Pin = { account: number; userId: UserId };

export const adminUsersApi = {
  list(pin: Pin) {
    return api().client.get("/api/v1/admin/users", AdminUsersListResponse, pin);
  },
  create(pin: Pin, body: { name: string; email: string; password: string; role: UserRole }) {
    return api().client.send("POST", "/api/v1/admin/users", body, AdminUserSummary, pin);
  },
  setRole(pin: Pin, userId: UserId, role: UserRole) {
    return api().client.send("PATCH", `/api/v1/admin/users/${encodeURIComponent(userId)}/role`, { role }, AdminUserSummary, pin);
  },
  ban(pin: Pin, userId: UserId, reason?: string) {
    return api().client.send("POST", `/api/v1/admin/users/${encodeURIComponent(userId)}/ban`, reason ? { reason } : {}, AdminUserSummary, pin);
  },
  unban(pin: Pin, userId: UserId) {
    return api().client.send("POST", `/api/v1/admin/users/${encodeURIComponent(userId)}/unban`, {}, AdminUserSummary, pin);
  },
  revokeSessions(pin: Pin, userId: UserId) {
    return api().client.send("POST", `/api/v1/admin/users/${encodeURIComponent(userId)}/revoke-sessions`, {}, EmptyResponse, pin);
  },
  remove(pin: Pin, userId: UserId) {
    return api().client.send("DELETE", `/api/v1/admin/users/${encodeURIComponent(userId)}`, undefined, EmptyResponse, pin);
  },
  getRegistrationSettings(pin: Pin) {
    return api().client.get("/api/v1/admin/settings/registration", RegistrationSettingsResponse, pin);
  },
  updateRegistrationSettings(pin: Pin, allowPublicSignup: boolean) {
    return api().client.send("PATCH", "/api/v1/admin/settings/registration", { allowPublicSignup }, RegistrationSettingsResponse, pin);
  },
};
