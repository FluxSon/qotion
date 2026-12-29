import type {
  ConsentId,
  PasskeyAssertion,
  PasskeyAttestation,
  PasskeyCreationOptions,
  PasskeyRequestOptions,
  SetupAccount,
  UserId,
} from "@tn/core/contracts";
import type { Db } from "../../db/client.ts";

/** Better Auth never leaks past infra/auth: everything here is our own shape. */
export type AuthUser = { id: UserId; email: string; name: string; image: string | null };
export type DeviceAccount = { index: number; user: AuthUser; sessionId: string };
export type ResolvedSession = { user: AuthUser; sessionId: string; accountIndex: number };
export type SignupGate = (email: string) => Promise<boolean>;

export interface OAuthValidatedQuery {
  clientId: string;
  clientName: string;
  redirectUri: string;
}

export interface OAuthAccessTokenClaims {
  userId: UserId;
  clientId: string;
  consentId: ConsentId;
  expiresAt: Date;
}

export type ConsentResolver = (userId: UserId, clientId: string) => Promise<ConsentId | null>;

export interface AuthOAuth {
  validateQuery(oauthQuery: string): Promise<OAuthValidatedQuery | null>;
  acceptConsent(input: { headers: Headers; oauthQuery: string; accept: boolean }): Promise<{ redirectUri: string }>;
  revokeTokens(userId: UserId, clientId: string): Promise<void>;
  /** The user of the device's active (most recently signed-in) session cookie, or null when there is none. */
  activeSessionUserId(headers: Headers): Promise<UserId | null>;
  clientNames(clientIds: string[]): Promise<Map<string, string>>;
  verifyAccessToken(token: string): Promise<OAuthAccessTokenClaims | null>;
  setConsentResolver(fn: ConsentResolver): void;
  authServerMetadata(request: Request): Promise<Record<string, unknown>>;
}

/** Whom a setup link signs in: an existing user, or the first account, which `finishSetup` creates */
export type SetupOwner = AuthUser | SetupAccount;

export interface FinishSetup {
  /** Tells this link from any other, without being the token itself */
  linkId: string;
  /** Uses the link up. Runs in the transaction that stores the passkey, so a failure gives the link back */
  claim(tx: Pick<Db, "orm">): Promise<SetupOwner>;
  response: PasskeyAttestation;
}

/** Every `start*` returns the options for the browser and the challenge cookie its `finish*` needs */
export interface AuthPasskeys {
  /** The host name every passkey made here belongs to; browsers offer them nowhere else */
  readonly rpId: string;
  startSignIn(headers: Headers): Promise<{ options: PasskeyRequestOptions; setCookie: Headers }>;
  finishSignIn(headers: Headers, response: PasskeyAssertion): Promise<Headers>;
  startAdd(headers: Headers, user: AuthUser): Promise<{ options: PasskeyCreationOptions; setCookie: Headers }>;
  finishAdd(headers: Headers, user: AuthUser, response: PasskeyAttestation): Promise<void>;
  startSetup(headers: Headers, input: { linkId: string; owner: SetupOwner }): Promise<{ options: PasskeyCreationOptions; setCookie: Headers }>;
  /** Uses the link up, stores the passkey and signs in; all of it or nothing */
  finishSetup(headers: Headers, input: FinishSetup): Promise<Headers>;
}

/** The person owns this email at Google, and an account here has it without being connected to Google */
export const GOOGLE_EMAIL_TAKEN = "google_email_taken";

export interface Auth {
  /** In-process; HTTP mounts only the Google callback, which redirects with `error=GOOGLE_EMAIL_TAKEN` for that one case. */
  handle(request: Request): Promise<Response>;
  /** createdAt asc, tie session id. */
  listAccounts(headers: Headers): Promise<DeviceAccount[]>;
  /** Throws AppError. */
  resolveSession(headers: Headers, index: number, userId: UserId): Promise<ResolvedSession>;
  /** 60 s re-validation. */
  isSessionValid(sessionId: string): Promise<boolean>;
  /** Batch 60 s re-validation; returns the subset of `ids` that are neither expired nor revoked. */
  validSessionIds(ids: string[]): Promise<Set<string>>;
  /** Returns Set-Cookie headers; fires onSessionRevoked once. */
  signOut(headers: Headers, index: number, userId: UserId): Promise<Headers>;
  /** NOT_FOUND if unconfigured. */
  googleSignIn(headers: Headers, next: string): Promise<{ url: string; setCookie: Headers }>;
  onUserCreated(fn: (user: AuthUser) => Promise<void>): void;
  onSessionRevoked(fn: (e: { userId: UserId; sessionId: string }) => Promise<void>): void;
  /** Invite-only: a missing gate or a throw denies. */
  setSignupGate(fn: SignupGate | null): void;
  readonly capabilities: { google: boolean; testAuth: boolean; mcp?: boolean; passkey?: boolean };
  /** For openapi securitySchemes. */
  readonly sessionCookieName: string;
  /** Present when `oauth.enabled` is true. */
  readonly oauth?: AuthOAuth;
  /** Absent when browsers would refuse passkeys at `appUrl` */
  readonly passkeys?: AuthPasskeys;
}
