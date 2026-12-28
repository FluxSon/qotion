/** Cookie-name prefix: `__Host-` in production (Secure, Path=/, no Domain: a sibling host cannot overwrite it). */
const PROD_PREFIX = "__Host-tn";
const DEV_PREFIX = "tn";

/** True when cookies should carry `__Host-` and `Secure` (production over HTTPS). */
export function useSecureCookieAttributes(isProduction: boolean, appUrl?: string): boolean {
  if (!isProduction) return false;
  if (appUrl === undefined) return true;
  try {
    return new URL(appUrl).protocol === "https:";
  } catch {
    return true;
  }
}

/**
 * Better Auth always prepends `__Secure-` when `useSecureCookies` is on, which would give
 * `__Secure-__Host-…`. So production keeps `useSecureCookies: false` and sets the `secure`
 * attribute and the `__Host-` prefix itself (cookiePrefix) — the browser then enforces the
 * `__Host-` rules (Secure, Path=/, no Domain). No `__Secure-` fallback, so no ADR.
 */
export function cookieConfig(isProduction: boolean, appUrl?: string) {
  const secure = useSecureCookieAttributes(isProduction, appUrl);
  return {
    useSecureCookies: false,
    cookiePrefix: secure ? PROD_PREFIX : DEV_PREFIX,
    defaultCookieAttributes: {
      httpOnly: true,
      sameSite: "lax" as const,
      secure,
      path: "/",
    },
  };
}

/** The emitted name of the session-token cookie (`auth.sessionCookieName`). */
export function sessionCookieName(isProduction: boolean, appUrl?: string): string {
  return `${cookieConfig(isProduction, appUrl).cookiePrefix}.session_token`;
}

/** A Set-Cookie value that expires `name` (same attributes as the one that set it). */
export function expiredCookie(name: string, secure: boolean): string {
  return `${name}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

/** Session lifetime. No sliding refresh is wired (see instance.ts), so this is the hard re-login interval. */
export const SESSION_EXPIRES_IN_SECONDS = 60 * 60 * 24 * 30;

/**
 * The `Cookie` header reduced to our device-session cookies: names starting with exactly
 * `<sessionCookieName>_multi-` (case-sensitive). Anything else, including look-alikes, is dropped.
 */
export function deviceCookieHeader(cookieHeader: string | null, sessionCookieName: string): string {
  if (cookieHeader === null) return "";
  const prefix = `${sessionCookieName}_multi-`;
  return cookieHeader
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(prefix) && part.indexOf("=") > prefix.length)
    .join("; ");
}
