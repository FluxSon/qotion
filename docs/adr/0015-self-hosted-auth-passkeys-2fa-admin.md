# ADR-0015: Self-hosted authentication (email/password, passkeys, TOTP 2FA, admin roles)

- Status: Accepted
- Supersedes: ADR-0003 §3 (Google-only sign-in)

## Context

Self-hosted Qotion instances previously required a Google OAuth client (`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`) for production sign-in. Many self-hosters want zero external OAuth dependencies, phishing-resistant passkeys, TOTP two-factor authentication, and simple instance-level user management.

## Decision

1. **Keep Better Auth contained behind `infra/auth/port.ts`** with explicit `/api/v1/*` routes and no `/api/auth/*` wildcard (preserving ADR-0003's core boundary).
2. **Enable Email/Password by default** with a 12-character minimum password length. Per-IP rate limiting is enforced by Fastify's `rateLimitPlugin` (with `trustProxy`), keeping Better Auth's internal rate limiter disabled because in-process `ba.handler` calls do not carry the proxy-resolved client IP.
3. **Enable Passkeys (`@better-auth/passkey`)** with `rpID` and `origin` derived from `BETTER_AUTH_URL` and `TRUSTED_ORIGINS` (non-loopback `http://` origins rejected in production).
4. **Enable TOTP 2FA (`twoFactor`)** with `issuer: "Qotion"`, `allowPasswordless: true`, and client-side QR rendering (`qrcode`) so TOTP secrets never leave the browser.
5. **Keep Google OAuth optional**, enabled only when both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are configured.
6. **First-user admin bootstrap & registration lockdown**:
   - When `user` count is `0`, the first registration is serialized and granted `role: "admin"`, then enters Qotion's existing personal workspace onboarding.
   - Public registration defaults to `invite-only` (`ALLOW_PUBLIC_SIGNUP=false`). Admins can toggle public registration live in **Settings → Users** (persisted in Postgres `auth_settings`).
   - Last-admin guards (demote/ban/delete) are serialized under `pg_advisory_xact_lock(71001)`.
7. **Ban enforcement**: Banning a user deletes all active sessions, deletes OAuth access/refresh tokens, revokes all `api_tokens` and `mcp_grants`, and checks `isUserBanned` on MCP Bearer verification.

## Threat Model Note: Unverified Email Sign-Up in `invite-only` Mode

When `SIGNUP_MODE=invite-only` and email/password sign-up is enabled without mandatory SMTP verification, self-hosters should be aware that knowing an invited email address could allow an unverified registration unless email delivery is configured or admins create users directly with temporary passwords. In closed/homelab deployments where only the admin knows who is invited and admins provision users directly from **Settings → Users**, this tradeoff avoids requiring an SMTP server to boot Qotion.
