# 0015: Passkey sign-in, with one-time setup links from the server

- **Status:** Proposed
- **Date:** 2026-12-28
- **Deciders:** maintainers
- **Supersedes:** none (extends ADR-0003)
- **Affects contracts:** DB schema, REST

## Context

Google was the only product sign-in (ADR-0003), so a person running Qotion for themselves had to create a Google
OAuth client before they could get in at all. Passkeys need no outside service and no stored secret, but they raise
two questions that Google answered for us: who may create an account, and how someone gets back in after losing the
device.

## Decision

1. **Plugin:** `@better-auth/passkey`, pinned to the version of `better-auth`, behind the `Auth` port. Its own HTTP
   endpoints stay unmounted; `/api/v1` routes call it in process.
2. **Ceremonies:** relying party = host name of `APP_URL`, origin = `APP_URL`, discoverable credentials, user
   verification required both ways. A challenge is bound to one user or one setup link. Off when `APP_URL` is an IP
   address or plain http on anything but `localhost`, because browsers refuse passkeys there.
3. **No open sign-up.** The first account needs a one-time link that the server prints to its log at start, or
   `dist/setup-link.js`. The link stops working as soon as any user exists.
4. **Recovery** is the same link for an existing user: `dist/setup-link.js --email <address>`. It adds a passkey and
   signs in; it removes nothing.
5. **Links:** 256 random bits after `#`, so they reach no request log. The database keeps a SHA-256 hash, for one
   hour. A link is used up in the transaction that stores the user, the passkey and the session.
6. **Setup links skip `SIGNUP_MODE`.** Only someone who can read the server's log or run commands on it has one.
   Every other sign-up still goes through the gate.
7. **The email of the first account is unverified** and stays so: it never matches an invitation, a Google account or
   an email notification.
8. The last way to sign in cannot be removed. A Google account counts only while Google is configured.

## Consequences

- Whoever can read the server log of an empty install can claim it. That person can already read its database.
- Passkeys belong to the host name. Changing the host in `APP_URL` makes them unusable until a recovery link adds
  new ones.
- A second person still needs Google: invitations do not create passkey accounts.
- Removing a passkey does not end sessions that are already open.
- Enforced by route tests with a software authenticator (foreign origin, replay, missing user verification, someone
  else's challenge, parallel links) and by a browser test with a virtual one.

## Alternatives considered

- **No sign-in for a single user:** every page open in the same browser, and every device on the same network, could
  reach the notes, and MCP consent and API tokens need a user.
- **Passwords:** they need hashing rules, resets and mail, or a second factor, to be as safe.
- **Open passkey sign-up on an empty server:** the first visitor would own it
