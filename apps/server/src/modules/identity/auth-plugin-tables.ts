import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, smallint, text, timestamp, type AnyPgColumn } from "drizzle-orm/pg-core";

export function makePasskey(userId: AnyPgColumn) {
  return pgTable(
    "passkey",
    {
      id: text("id").primaryKey(),
      name: text("name"),
      publicKey: text("public_key").notNull(),
      userId: text("user_id")
        .notNull()
        .references(() => userId, { onDelete: "cascade" }),
      credentialID: text("credential_id").notNull(),
      counter: integer("counter").notNull(),
      deviceType: text("device_type").notNull(),
      backedUp: boolean("backed_up").notNull(),
      transports: text("transports"),
      createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
      aaguid: text("aaguid"),
    },
    (table) => [
      index("passkey_userId_idx").on(table.userId),
      index("passkey_credentialID_idx").on(table.credentialID),
    ],
  );
}

export function makeTwoFactor(userId: AnyPgColumn) {
  return pgTable(
    "two_factor",
    {
      id: text("id").primaryKey(),
      secret: text("secret").notNull(),
      backupCodes: text("backup_codes").notNull(),
      userId: text("user_id")
        .notNull()
        .references(() => userId, { onDelete: "cascade" }),
      verified: boolean("verified").default(true),
      failedVerificationCount: integer("failed_verification_count").default(0),
      lockedUntil: timestamp("locked_until", { withTimezone: true }),
    },
    (table) => [
      index("twoFactor_userId_idx").on(table.userId),
      index("twoFactor_secret_idx").on(table.secret),
    ],
  );
}

export function makeAuthSettings(userId: AnyPgColumn) {
  return pgTable(
    "auth_settings",
    {
      id: smallint("id").primaryKey(),
      allowPublicSignup: boolean("allow_public_signup"),
      updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
      updatedBy: text("updated_by").references(() => userId, { onDelete: "set null" }),
    },
    (table) => [check("auth_settings_singleton_chk", sql`${table.id} = 1`)],
  );
}
