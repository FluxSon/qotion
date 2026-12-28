import type { Meta } from "@tn/core/contracts";
import { useCallback, useState, type ReactElement } from "react";
import { EmailAuthForm } from "./EmailAuthForm.tsx";
import { GoogleMark } from "./GoogleMark.tsx";
import { PasskeyButton } from "./PasskeyButton.tsx";
import { TestSignInForm } from "./TestSignInForm.tsx";
import { TwoFactorForm } from "./TwoFactorForm.tsx";
import type { SignInActions } from "./useSignIn.ts";

export interface SignInOptionsProps {
  meta: Meta | null;
  signIn: SignInActions;
}

function AlternativeButtons(props: {
  showPasskey: boolean;
  google: boolean;
  showEmail: boolean;
  submitting: boolean;
  onGoogle(): void;
  onPasskey(): void;
  onConditional(signal: AbortSignal): void;
}): ReactElement | null {
  const { showPasskey, google, showEmail, submitting } = props;
  if (!showPasskey && !google) return null;
  return (
    <>
      {showEmail ? <div className="sign-in__divider" aria-hidden="true">or</div> : null}
      {showPasskey ? (
        <PasskeyButton disabled={submitting} onClick={props.onPasskey} onConditional={props.onConditional} />
      ) : null}
      {google ? (
        <button type="button" className="sign-in__google" disabled={submitting} aria-busy={submitting} onClick={props.onGoogle}>
          <GoogleMark />
          <span>{submitting ? "Redirecting to Google…" : "Continue with Google"}</span>
        </button>
      ) : null}
    </>
  );
}

function EmailSection(props: {
  mode: "sign-in" | "sign-up" | "bootstrap";
  allowToggle: boolean;
  creating: boolean;
  submitting: boolean;
  onToggle(): void;
  onSignIn(email: string, password: string): void;
  onSignUp(name: string, email: string, password: string): void;
}): ReactElement {
  return (
    <>
      <EmailAuthForm mode={props.mode} disabled={props.submitting} onSignIn={props.onSignIn} onSignUp={props.onSignUp} />
      {props.allowToggle ? (
        <button type="button" className="sign-in__retry" disabled={props.submitting} onClick={props.onToggle}>
          {props.creating ? "Already have an account? Sign in" : "Create an account"}
        </button>
      ) : null}
    </>
  );
}

function deriveFlags(caps: Meta["capabilities"], creating: boolean) {
  const showEmail = caps.emailPassword !== false;
  const mode: "sign-in" | "sign-up" | "bootstrap" = caps.needsBootstrap
    ? "bootstrap"
    : creating && caps.allowSignup
      ? "sign-up"
      : "sign-in";
  return {
    showEmail,
    mode,
    allowToggle: showEmail && Boolean(caps.allowSignup) && !caps.needsBootstrap,
    showPasskey: caps.passkey !== false && !caps.needsBootstrap,
    unconfigured: !caps.google && !caps.testAuth && !showEmail,
  };
}

export function SignInOptions({ meta, signIn }: SignInOptionsProps): ReactElement | null {
  const [creating, setCreating] = useState(false);
  const passkeySignIn = signIn.passkeySignIn;
  const handleConditional = useCallback((signal: AbortSignal) => {
    void passkeySignIn({ conditional: true, signal });
  }, [passkeySignIn]);

  if (meta === null) return null;
  if (signIn.twoFactorPending) {
    return (
      <TwoFactorForm
        disabled={signIn.submitting}
        onVerify={(code, isBackup) => void signIn.verifyTwoFactor(code, isBackup)}
        onCancel={signIn.cancelTwoFactor}
      />
    );
  }

  const { google, testAuth } = meta.capabilities;
  const flags = deriveFlags(meta.capabilities, creating);

  return (
    <>
      {flags.showEmail ? (
        <EmailSection
          mode={flags.mode}
          allowToggle={flags.allowToggle}
          creating={creating}
          submitting={signIn.submitting}
          onToggle={() => setCreating((v) => !v)}
          onSignIn={(email, password) => void signIn.emailSignIn(email, password)}
          onSignUp={(name, email, password) => void signIn.emailSignUp(name, email, password)}
        />
      ) : null}
      <AlternativeButtons
        showPasskey={flags.showPasskey}
        google={google}
        showEmail={flags.showEmail}
        submitting={signIn.submitting}
        onGoogle={() => void signIn.google()}
        onPasskey={() => void signIn.passkeySignIn()}
        onConditional={handleConditional}
      />
      {flags.unconfigured ? <p className="sign-in__hint" role="status">Sign-in is not configured on this server.</p> : null}
      {testAuth ? (
        <>
          <div className="sign-in__divider" aria-hidden="true">dev</div>
          <TestSignInForm disabled={signIn.submitting} onSubmit={(email, name) => void signIn.test(email, name)} />
        </>
      ) : null}
    </>
  );
}
