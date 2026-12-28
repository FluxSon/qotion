import { z } from "zod";
import { UserId } from "../../ids.ts";

export const MIN_PASSWORD_LENGTH = 12;

export const EmailSignUpRequest = z
  .strictObject({
    name: z.string().trim().min(1).max(80),
    email: z.string().trim().email().max(320),
    password: z.string().min(MIN_PASSWORD_LENGTH).max(256),
  })
  .meta({
    id: "EmailSignUpRequest",
    description: "Register a new account with email and password (12+ characters)",
    examples: [{ name: "Ada Lovelace", email: "ada@example.com", password: "correct-horse-battery-staple" }],
  });
export type EmailSignUpRequest = z.infer<typeof EmailSignUpRequest>;

export const EmailSignInRequest = z
  .strictObject({
    email: z.string().trim().email().max(320),
    password: z.string().min(1).max(256),
  })
  .meta({
    id: "EmailSignInRequest",
    description: "Sign in with email and password",
    examples: [{ email: "ada@example.com", password: "correct-horse-battery-staple" }],
  });
export type EmailSignInRequest = z.infer<typeof EmailSignInRequest>;

export const VerifyTwoFactorLoginRequest = z
  .strictObject({
    code: z.string().trim().min(6).max(32),
    isBackupCode: z.boolean().optional(),
    trustDevice: z.boolean().optional(),
  })
  .meta({
    id: "VerifyTwoFactorLoginRequest",
    description: "Complete a sign-in challenge using a TOTP code or single-use backup code",
    examples: [{ code: "123456", isBackupCode: false, trustDevice: false }],
  });
export type VerifyTwoFactorLoginRequest = z.infer<typeof VerifyTwoFactorLoginRequest>;

export const AuthSignInResponse = z
  .object({
    twoFactorRequired: z.boolean(),
    accountIndex: z.number().int().min(0).max(4).optional(),
    userId: UserId.optional(),
    created: z.boolean().optional(),
  })
  .meta({
    id: "AuthSignInResponse",
    description: "Result of email/password, 2FA, or passkey authentication",
    examples: [{ twoFactorRequired: false, accountIndex: 0, userId: "01950000-0000-7000-8000-000000000001", created: false }],
  });
export type AuthSignInResponse = z.infer<typeof AuthSignInResponse>;

export const PasskeyOptionsResponse = z
  .object({
    options: z.record(z.string(), z.unknown()),
  })
  .meta({
    id: "PasskeyOptionsResponse",
    description: "WebAuthn credential request or creation options",
    examples: [{ options: {} }],
  });
export type PasskeyOptionsResponse = z.infer<typeof PasskeyOptionsResponse>;

export const PasskeyVerifyRequest = z
  .strictObject({
    response: z.record(z.string(), z.unknown()),
    name: z.string().trim().min(1).max(80).optional(),
  })
  .meta({
    id: "PasskeyVerifyRequest",
    description: "WebAuthn assertion or attestation payload returned by navigator.credentials",
    examples: [{ response: {}, name: "MacBook Touch ID" }],
  });
export type PasskeyVerifyRequest = z.infer<typeof PasskeyVerifyRequest>;
