import { randomBytes } from "node:crypto";
import { z } from "zod";
import { optional, type NodeEnv } from "./env-schema.ts";

// Sign-in settings: secrets, Google OAuth and who may sign up.

export type SignupMode =
  | { kind: "open" }
  | { kind: "invite-only" }
  | { kind: "domains"; domains: string[] };

export const authEnvFields = {
  BETTER_AUTH_SECRET: optional(z.string().min(1)),
  BETTER_AUTH_URL: optional(z.url({ protocol: /^https?$/ })),
  TRUSTED_ORIGINS: optional(z.string().min(1)),
  ALLOW_PUBLIC_SIGNUP: optional(z.enum(["0", "1", "true", "false"])),
  INVITE_SECRET: optional(z.string().min(1)),
  GOOGLE_CLIENT_ID: optional(z.string().min(1)),
  GOOGLE_CLIENT_SECRET: optional(z.string().min(1)),
  SIGNUP_MODE: optional(z.string().min(1)),
};

type AuthSource = z.infer<z.ZodObject<typeof authEnvFields>>;

function parseSignupMode(raw: string | undefined): SignupMode | null {
  if (raw === undefined || raw === "open") return { kind: "open" };
  if (raw === "invite-only") return { kind: "invite-only" };
  if (!raw.startsWith("domain:")) return null;
  const list = raw.slice("domain:".length).split(",");
  const domains: string[] = [];
  for (const item of list) {
    const trimmed = item.trim().toLowerCase();
    if (trimmed.length === 0) return null;
    domains.push(trimmed);
  }
  return domains.length > 0 ? { kind: "domains", domains } : null;
}

export function resolveTrustedOrigins(opts: {
  appUrl: string;
  betterAuthUrl: string;
  raw: string | undefined;
  nodeEnv?: NodeEnv;
  errors: Set<string>;
}): string[] {
  const out = new Set<string>([new URL(opts.appUrl).origin, new URL(opts.betterAuthUrl).origin]);
  if (opts.raw === undefined) return [...out];
  for (const part of opts.raw.split(",")) {
    const trimmed = part.trim();
    if (trimmed.length === 0) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        opts.errors.add("TRUSTED_ORIGINS");
        continue;
      }
      const isLoopback = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]";
      if (opts.nodeEnv === "production" && parsed.protocol === "http:" && !isLoopback) {
        opts.errors.add("TRUSTED_ORIGINS");
        continue;
      }
      out.add(parsed.origin);
    } catch {
      opts.errors.add("TRUSTED_ORIGINS");
    }
  }
  return [...out];
}

export function resolveSecret(opts: {
  key: "BETTER_AUTH_SECRET" | "INVITE_SECRET";
  raw: string | undefined;
  nodeEnv: NodeEnv;
  errors: Set<string>;
}): string {
  const { key, raw, nodeEnv, errors } = opts;
  if (raw === undefined) {
    if (nodeEnv === "production") {
      errors.add(key);
      return "";
    }
    if (nodeEnv === "development") {
      console.warn(`${key} is unset; using a random per-process secret`);
    }
    return randomBytes(32).toString("hex");
  }
  if (nodeEnv !== "test" && raw.toLowerCase().includes("change-me")) {
    errors.add(key);
  }
  if (nodeEnv === "production" && raw.length < 32) {
    errors.add(key);
  }
  return raw;
}

export function resolveGoogle(s: AuthSource, errors: Set<string>): { clientId: string; clientSecret: string } | null {
  if (s.GOOGLE_CLIENT_ID === undefined && s.GOOGLE_CLIENT_SECRET === undefined) return null;
  if (s.GOOGLE_CLIENT_ID === undefined) errors.add("GOOGLE_CLIENT_ID");
  if (s.GOOGLE_CLIENT_SECRET === undefined) errors.add("GOOGLE_CLIENT_SECRET");
  return { clientId: s.GOOGLE_CLIENT_ID ?? "", clientSecret: s.GOOGLE_CLIENT_SECRET ?? "" };
}

export function resolveSignupMode(
  raw: string | undefined,
  allowPublicSignup: string | undefined,
  errors: Set<string>,
): SignupMode {
  if (raw !== undefined) {
    const mode = parseSignupMode(raw);
    if (mode !== null) return mode;
    errors.add("SIGNUP_MODE");
    return { kind: "invite-only" };
  }
  if (allowPublicSignup === "1" || allowPublicSignup === "true") return { kind: "open" };
  return { kind: "invite-only" };
}
