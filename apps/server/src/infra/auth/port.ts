import type { ConsentId, UserId } from "@tn/core/contracts";

export type UserRole = "admin" | "user";

/** Better Auth never leaks past infra/auth: everything here is our own shape. */
export type AuthUser = {
  id: UserId;
  email: string;
  name: string;
  image: string | null;
  role?: UserRole;
  twoFactorEnabled?: boolean;
};
export type DeviceAccount = { index: number; user: AuthUser; sessionId: string };
export type ResolvedSession = { user: AuthUser; sessionId: string; accountIndex: number };
export type SignupGate = (email: string) => Promise<boolean>;

export type AuthCapabilities = {
  google: boolean;
  testAuth: boolean;
  mcp?: boolean;
  emailPassword?: boolean;
  passkey?: boolean;
  twoFactor?: boolean;
  allowSignup?: boolean;
};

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

export interface UserSessionInfo {
  id: string;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  expiresAt: string;
  current: boolean;
}

export interface PasskeyRecord {
  id: string;
  name: string | null;
  deviceType: string;
  backedUp: boolean;
  createdAt: string;
}

export interface AdminUserRecord {
  id: UserId;
  name: string;
  email: string;
  image: string | null;
  role: UserRole;
  twoFactorEnabled: boolean;
  banned: boolean;
  banReason: string | null;
  banExpires: string | null;
  createdAt: string;
}

export interface EmailAuthResult {
  twoFactorRequired: boolean;
  user?: AuthUser;
  setCookie: Headers;
}

export interface Auth {
  /** In-process; HTTP mounts only the Google callback and OAuth allowlist. */
  handle(request: Request): Promise<Response>;
  /** createdAt asc, tie session id. */
  listAccounts(headers: Headers): Promise<DeviceAccount[]>;
  /** Throws AppError. */
  resolveSession(headers: Headers, index: number, userId: UserId): Promise<ResolvedSession>;
  /** Returns Headers presenting the given session's multi-session cookie as the active cookie for BA endpoints. */
  headersForSession(headers: Headers, sessionId: string): Promise<Headers>;
  /** 60 s re-validation. */
  isSessionValid(sessionId: string): Promise<boolean>;
  /** Batch 60 s re-validation; returns the subset of `ids` that are neither expired nor revoked. */
  validSessionIds(ids: string[]): Promise<Set<string>>;
  /** Returns Set-Cookie headers; fires onSessionRevoked once. */
  signOut(headers: Headers, index: number, userId: UserId): Promise<Headers>;
  /** NOT_FOUND if unconfigured. */
  googleSignIn(headers: Headers, next: string): Promise<{ url: string; setCookie: Headers }>;
  hasAnyUser(): Promise<boolean>;
  signUpEmail(headers: Headers, body: { name: string; email: string; password: string }): Promise<{ user: AuthUser; setCookie: Headers }>;
  signInEmail(headers: Headers, body: { email: string; password: string }): Promise<EmailAuthResult>;
  verifyTwoFactorLogin(headers: Headers, body: { code: string; isBackupCode?: boolean; trustDevice?: boolean }): Promise<{ user: AuthUser; setCookie: Headers }>;
  passkeyAuthOptions(headers: Headers): Promise<{ options: Record<string, unknown>; setCookie: Headers }>;
  passkeyAuthVerify(headers: Headers, body: { response: Record<string, unknown> }): Promise<{ user: AuthUser; setCookie: Headers }>;
  changePassword(headers: Headers, body: { currentPassword: string; newPassword: string; revokeOtherSessions?: boolean }): Promise<{ setCookie: Headers }>;
  listUserSessions(userId: UserId, currentSessionId: string): Promise<UserSessionInfo[]>;
  revokeUserSession(userId: UserId, sessionId: string): Promise<void>;
  listPasskeys(userId: UserId): Promise<PasskeyRecord[]>;
  passkeyRegisterOptions(headers: Headers, body: { name?: string }): Promise<{ options: Record<string, unknown>; setCookie: Headers }>;
  passkeyRegisterVerify(headers: Headers, body: { response: Record<string, unknown>; name?: string }): Promise<PasskeyRecord>;
  renamePasskey(userId: UserId, input: { id: string; name: string }): Promise<PasskeyRecord>;
  deletePasskey(userId: UserId, id: string): Promise<void>;
  enableTwoFactor(headers: Headers, password?: string): Promise<{ totpURI: string; backupCodes: string[]; setCookie: Headers }>;
  verifyTwoFactorSetup(headers: Headers, code: string): Promise<{ setCookie: Headers }>;
  disableTwoFactor(headers: Headers, password?: string): Promise<{ setCookie: Headers }>;
  generateBackupCodes(headers: Headers, password?: string): Promise<{ backupCodes: string[] }>;
  adminListUsers(): Promise<AdminUserRecord[]>;
  adminCreateUser(body: { name: string; email: string; password: string; role: UserRole }): Promise<AdminUserRecord>;
  adminSetRole(userId: UserId, role: UserRole): Promise<AdminUserRecord>;
  adminBanUser(userId: UserId, reason?: string): Promise<AdminUserRecord>;
  adminUnbanUser(userId: UserId): Promise<AdminUserRecord>;
  adminRevokeUserSessions(userId: UserId): Promise<void>;
  adminDeleteUser(userId: UserId): Promise<void>;
  isUserBanned(userId: UserId): Promise<boolean>;
  getAllowPublicSignup(): Promise<boolean>;
  setAllowPublicSignup(allow: boolean, updatedBy: UserId): Promise<{ allowPublicSignup: boolean }>;
  onUserCreated(fn: (user: AuthUser) => Promise<void>): void;
  onSessionRevoked(fn: (e: { userId: UserId; sessionId: string }) => Promise<void>): void;
  /** Invite-only: a missing gate or a throw denies. */
  setSignupGate(fn: SignupGate | null): void;
  readonly capabilities: AuthCapabilities;
  /** For openapi securitySchemes. */
  readonly sessionCookieName: string;
  /** Present when `oauth.enabled` is true. */
  readonly oauth?: AuthOAuth;
}
