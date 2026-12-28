import { z } from "zod";
import { UserId } from "../../ids.ts";
import { HttpsUrl } from "./accounts.ts";
import { MIN_PASSWORD_LENGTH } from "./auth.ts";

export const UserRole = z.enum(["admin", "user"]).meta({
  id: "UserRole",
  description: "Instance-level role for user management",
});
export type UserRole = z.infer<typeof UserRole>;

export const AdminUserIdParam = z
  .object({
    userId: UserId,
  })
  .meta({ id: "AdminUserIdParam", description: "Target user identifier" });

export const AdminUserSummary = z
  .object({
    id: UserId,
    name: z.string(),
    email: z.string(),
    image: HttpsUrl.nullable(),
    role: UserRole,
    twoFactorEnabled: z.boolean(),
    banned: z.boolean(),
    banReason: z.string().nullable(),
    banExpires: z.string().nullable(),
    createdAt: z.string(),
  })
  .meta({ id: "AdminUserSummary", description: "User record visible in admin user management" });
export type AdminUserSummary = z.infer<typeof AdminUserSummary>;

export const AdminUsersListResponse = z
  .object({
    users: z.array(AdminUserSummary),
  })
  .meta({ id: "AdminUsersListResponse", description: "All users registered on this Qotion instance" });
export type AdminUsersListResponse = z.infer<typeof AdminUsersListResponse>;

export const AdminCreateUserRequest = z
  .strictObject({
    name: z.string().trim().min(1).max(80),
    email: z.string().trim().email().max(320),
    password: z.string().min(MIN_PASSWORD_LENGTH).max(256),
    role: UserRole,
  })
  .meta({ id: "AdminCreateUserRequest", description: "Create a new user account as an admin" });
export type AdminCreateUserRequest = z.infer<typeof AdminCreateUserRequest>;

export const AdminSetRoleRequest = z
  .strictObject({
    role: UserRole,
  })
  .meta({ id: "AdminSetRoleRequest", description: "Assign a new instance role to a user" });
export type AdminSetRoleRequest = z.infer<typeof AdminSetRoleRequest>;

export const AdminBanUserRequest = z
  .strictObject({
    reason: z.string().trim().max(500).optional(),
  })
  .meta({ id: "AdminBanUserRequest", description: "Optional reason for banning a user" });
export type AdminBanUserRequest = z.infer<typeof AdminBanUserRequest>;

export const RegistrationSettingsResponse = z
  .object({
    allowPublicSignup: z.boolean(),
  })
  .meta({
    id: "RegistrationSettingsResponse",
    description: "Whether public self-registration is currently enabled on this instance",
    examples: [{ allowPublicSignup: false }],
  });
export type RegistrationSettingsResponse = z.infer<typeof RegistrationSettingsResponse>;

export const UpdateRegistrationSettingsRequest = z
  .strictObject({
    allowPublicSignup: z.boolean(),
  })
  .meta({
    id: "UpdateRegistrationSettingsRequest",
    description: "Enable or disable public self-registration on this instance",
    examples: [{ allowPublicSignup: true }],
  });
export type UpdateRegistrationSettingsRequest = z.infer<typeof UpdateRegistrationSettingsRequest>;
