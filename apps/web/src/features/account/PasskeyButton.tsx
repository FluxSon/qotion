import { useEffect, type ReactElement } from "react";
import { isConditionalUiSupported, isPasskeySupported } from "../../common/webauthn/index.ts";

export interface PasskeyButtonProps {
  disabled: boolean;
  onClick(): void;
  onConditional(): void;
}

export function PasskeyButton({ disabled, onClick, onConditional }: PasskeyButtonProps): ReactElement | null {
  const supported = isPasskeySupported();

  useEffect(() => {
    if (!supported) return;
    let active = true;
    void isConditionalUiSupported().then((ok) => {
      if (active && ok) onConditional();
    });
    return () => {
      active = false;
    };
  }, [supported, onConditional]);

  if (!supported) return null;
  return (
    <button type="button" className="sign-in__google" disabled={disabled} onClick={onClick}>
      <span>Sign in with a passkey</span>
    </button>
  );
}
