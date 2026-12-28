import type { Meta } from "@tn/core/contracts";
import { useState, type ReactElement, type ReactNode } from "react";
import { IconKey } from "../../common/ui/index.ts";
import { GoogleMark } from "./GoogleMark.tsx";
import { TestSignInForm } from "./TestSignInForm.tsx";
import type { SignInActions } from "./useSignIn.ts";

export interface SignInOptionsProps {
  meta: Meta | null;
  signIn: SignInActions;
}

/** Google and passkeys are the product logins; the test form renders only when the server enables it (dev). */
export function SignInOptions({ meta, signIn }: SignInOptionsProps): ReactElement | null {
  if (meta === null) return null;
  const { google, testAuth, passkey = false } = meta.capabilities;
  if (!google && !passkey && !testAuth) {
    return (
      <p className="sign-in__hint" role="status">
        Sign-in is not configured on this server.
      </p>
    );
  }
  return (
    <>
      <ProductLogins google={google} passkey={passkey} primary={!testAuth} signIn={signIn} />
      {(google || passkey) && testAuth ? (
        <div className="sign-in__divider" aria-hidden="true">
          or
        </div>
      ) : null}
      {testAuth ? <TestSignInForm disabled={signIn.submitting} onSubmit={(email, name) => void signIn.test(email, name)} /> : null}
    </>
  );
}

interface ProductLoginsProps {
  google: boolean;
  passkey: boolean;
  /** Whether the first button is the page's main action */
  primary: boolean;
  signIn: SignInActions;
}

function ProductLogins({ google, passkey, primary, signIn }: ProductLoginsProps): ReactElement {
  return (
    <div className="sign-in__buttons">
      {google ? (
        <LoginButton icon={<GoogleMark />} label="Continue with Google" busyLabel="Redirecting to Google…" primary={primary} disabled={signIn.submitting} onPress={signIn.google} />
      ) : null}
      {passkey ? (
        <LoginButton icon={<IconKey />} label="Sign in with a passkey" busyLabel="Waiting for your passkey…" primary={primary && !google} disabled={signIn.submitting} onPress={signIn.passkey} />
      ) : null}
      {passkey && !google && primary ? <p className="sign-in__foot">New here? Open the setup link from the server&apos;s log.</p> : null}
    </div>
  );
}

interface LoginButtonProps {
  icon: ReactNode;
  label: string;
  busyLabel: string;
  primary: boolean;
  disabled: boolean;
  onPress: () => Promise<void>;
}

function LoginButton({ icon, label, busyLabel, primary, disabled, onPress }: LoginButtonProps): ReactElement {
  const [pressed, setPressed] = useState(false);
  const busy = pressed && disabled;
  return (
    <button
      type="button"
      className={primary ? "sign-in__google sign-in__google--primary" : "sign-in__google"}
      disabled={disabled}
      aria-busy={busy}
      onClick={() => {
        setPressed(true);
        void onPress().finally(() => setPressed(false));
      }}
    >
      {icon}
      <span>{busy ? busyLabel : label}</span>
    </button>
  );
}
