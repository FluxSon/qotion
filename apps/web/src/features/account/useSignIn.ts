import { useState } from "react";
import { ApiError } from "../../common/api/index.ts";
import { navigate } from "../../common/routing/index.ts";
import { passkeyErrorText } from "../../common/webauthn/passkey.ts";
import { landingAfterSignIn, navigateAfterSignIn, safeNext } from "./next.ts";
import { signInWithPasskey } from "./passkeyApi.ts";
import { accountActions } from "./store.ts";

export const LIMIT_MESSAGE = "This device already has 5 accounts signed in. Log one out, then try again.";

export function signInErrorText(err: unknown): string {
  if (err instanceof ApiError && err.code === "ACCOUNT_LIMIT") return LIMIT_MESSAGE;
  const passkey = passkeyErrorText(err);
  if (passkey !== null) return passkey;
  if (err instanceof Error) return err.message;
  return "Sign-in failed. Please try again.";
}

/** Loads the account whose session cookie was just set and opens it */
export async function openNewSession(next: string | null, isNew: boolean): Promise<void> {
  const target = await accountActions.finishSignIn({ next, isNew });
  if (target === null) throw new Error("You are signed in, but your account didn't load. Reload the page.");
  navigateAfterSignIn(target);
}

export interface SignInActions {
  submitting: boolean;
  submitError: string | null;
  google(): Promise<void>;
  passkey(): Promise<void>;
  test(email: string, name: string): Promise<void>;
}

/** Sign-in submit state and handlers; `nextParam` is the raw (unsafe) `?next=` value. */
export function useSignIn(nextParam: string | null): SignInActions {
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  async function run(go: () => Promise<void>): Promise<void> {
    setSubmitError(null);
    setSubmitting(true);
    try {
      await go();
    } catch (err) {
      setSubmitError(signInErrorText(err));
      setSubmitting(false);
    }
  }

  return {
    submitting,
    submitError,
    google: () => run(async () => window.location.assign(await accountActions.signInGoogle(safeNext(nextParam)))),
    passkey: () =>
      run(async () => {
        await signInWithPasskey();
        await openNewSession(nextParam, false);
      }),
    test: (email, name) =>
      run(async () => {
        const result = await accountActions.signInTest(email, name);
        navigate(landingAfterSignIn({ next: nextParam, ...result }), { replace: true });
      }),
  };
}
