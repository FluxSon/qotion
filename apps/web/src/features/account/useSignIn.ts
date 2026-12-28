import { useState } from "react";
import { ApiError } from "../../common/api/index.ts";
import { getPasskeyCredential } from "../../common/webauthn/index.ts";
import { landingAfterSignIn, navigateAfterSignIn, safeNext } from "./next.ts";
import { accountActions } from "./store.ts";
import type { AuthFlowResult } from "./storeFlows.ts";

export const LIMIT_MESSAGE = "This device already has 5 accounts signed in. Log one out, then try again.";

function errorMessage(err: unknown): string {
  if (err instanceof ApiError && err.code === "ACCOUNT_LIMIT") return LIMIT_MESSAGE;
  if (err instanceof Error) return err.message;
  return "Sign-in failed. Please try again.";
}

export interface SignInActions {
  submitting: boolean;
  submitError: string | null;
  twoFactorPending: boolean;
  google(): Promise<void>;
  test(email: string, name: string): Promise<void>;
  emailSignIn(email: string, password: string): Promise<void>;
  emailSignUp(name: string, email: string, password: string): Promise<void>;
  verifyTwoFactor(code: string, isBackupCode: boolean): Promise<void>;
  cancelTwoFactor(): void;
  passkeySignIn(opts?: { conditional?: boolean }): Promise<void>;
}

/** Sign-in submit state and handlers; `nextParam` is the raw (unsafe) `?next=` value. */
export function useSignIn(nextParam: string | null): SignInActions {
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [twoFactorPending, setTwoFactorPending] = useState(false);

  function finish(result: AuthFlowResult): void {
    if (result.twoFactorRequired) {
      setTwoFactorPending(true);
      setSubmitting(false);
      return;
    }
    navigateAfterSignIn(landingAfterSignIn({ next: nextParam, ...result }));
  }

  async function run(go: () => Promise<void>): Promise<void> {
    setSubmitError(null);
    setSubmitting(true);
    try {
      await go();
    } catch (err) {
      setSubmitError(errorMessage(err));
      setSubmitting(false);
    }
  }

  return {
    submitting,
    submitError,
    twoFactorPending,
    google: () => run(async () => window.location.assign(await accountActions.signInGoogle(safeNext(nextParam)))),
    test: (email, name) =>
      run(async () => {
        const result = await accountActions.signInTest(email, name);
        navigateAfterSignIn(landingAfterSignIn({ next: nextParam, ...result }));
      }),
    emailSignIn: (email, password) => run(async () => finish(await accountActions.signInEmail(email, password))),
    emailSignUp: (name, email, password) => run(async () => finish(await accountActions.signUpEmail(name, email, password))),
    verifyTwoFactor: (code, isBackupCode) => run(async () => finish(await accountActions.verifyTwoFactorLogin(code, isBackupCode))),
    cancelTwoFactor: () => {
      setTwoFactorPending(false);
      setSubmitError(null);
    },
    passkeySignIn: async (opts) => {
      if (opts?.conditional === true) {
        try {
          const options = await accountActions.passkeyAuthOptions();
          const assertion = await getPasskeyCredential(options, { mediation: "conditional" });
          finish(await accountActions.signInPasskey(assertion));
        } catch {
          // Conditional UI aborts silently when the user types or navigates away.
        }
        return;
      }
      await run(async () => {
        const options = await accountActions.passkeyAuthOptions();
        const assertion = await getPasskeyCredential(options);
        finish(await accountActions.signInPasskey(assertion));
      });
    },
  };
}
