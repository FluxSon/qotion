import { useEffect, useRef, type ReactElement } from "react";
import { isConditionalUiSupported, isPasskeySupported } from "../../common/webauthn/index.ts";

export interface PasskeyButtonProps {
  disabled: boolean;
  onClick(): void;
  onConditional(signal: AbortSignal): void;
}

export function PasskeyButton({ disabled, onClick, onConditional }: PasskeyButtonProps): ReactElement | null {
  const supported = isPasskeySupported();
  const abortRef = useRef<AbortController | null>(null);
  const onConditionalRef = useRef(onConditional);

  useEffect(() => {
    onConditionalRef.current = onConditional;
  });

  useEffect(() => {
    if (!supported) return;
    const controller = new AbortController();
    abortRef.current = controller;
    void isConditionalUiSupported().then((ok) => {
      if (ok && !controller.signal.aborted) onConditionalRef.current(controller.signal);
    });
    return () => {
      controller.abort();
      if (abortRef.current === controller) abortRef.current = null;
    };
  }, [supported]);

  if (!supported) return null;
  return (
    <button
      type="button"
      className="sign-in__google"
      disabled={disabled}
      onClick={() => {
        abortRef.current?.abort();
        onClick();
      }}
    >
      <span>Sign in with a passkey</span>
    </button>
  );
}
