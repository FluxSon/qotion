import type { PasskeyInfo } from "@tn/core/contracts";
import { useCallback, useEffect, useState, type ReactElement } from "react";
import { toastStore } from "../../../common/ui/index.ts";
import { createPasskeyCredential, isPasskeySupported } from "../../../common/webauthn/index.ts";
import { SettingsGroup } from "../SettingRow.tsx";
import { securityApi, type Pin } from "./api.ts";

export function PasskeysSection({ pin }: { pin: Pin }): ReactElement {
  const [passkeys, setPasskeys] = useState<PasskeyInfo[]>([]);
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const supported = isPasskeySupported();

  const load = useCallback(async () => {
    try {
      const res = await securityApi.listPasskeys(pin);
      setPasskeys(res.passkeys);
    } catch {
      setError("Could not load passkeys.");
    }
  }, [pin]);

  useEffect(() => {
    let active = true;
    securityApi.listPasskeys(pin).then(
      (res) => { if (active) setPasskeys(res.passkeys); },
      () => { if (active) setError("Could not load passkeys."); },
    );
    return () => { active = false; };
  }, [pin]);

  async function addPasskey(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const label = newName.trim() || undefined;
      const { options } = await securityApi.passkeyRegisterOptions(pin, label);
      const attestation = await createPasskeyCredential(options);
      await securityApi.passkeyRegisterVerify(pin, { response: attestation, ...(label ? { name: label } : {}) });
      setNewName("");
      toastStore.show({ message: "Passkey added" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add passkey.");
    } finally {
      setBusy(false);
    }
  }

  async function rename(pk: PasskeyInfo): Promise<void> {
    const next = window.prompt("Rename passkey", pk.name ?? "");
    if (!next || !next.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await securityApi.renamePasskey(pin, { id: pk.id, name: next.trim() });
      toastStore.show({ message: "Passkey renamed" });
      await load();
    } catch {
      setError("Could not rename passkey.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(pk: PasskeyInfo): Promise<void> {
    if (!window.confirm(`Delete passkey "${pk.name ?? "Unnamed"}"?`)) return;
    setBusy(true);
    setError(null);
    try {
      await securityApi.deletePasskey(pin, pk.id);
      toastStore.show({ message: "Passkey deleted" });
      await load();
    } catch {
      setError("Could not delete passkey.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsGroup title="Passkeys">
      <div className="security__form">
        {supported ? (
          <div className="security__inline">
            <input
              className="settings-input"
              aria-label="Passkey name"
              type="text"
              placeholder="Passkey name (optional)"
              value={newName}
              maxLength={80}
              onChange={(e) => setNewName(e.target.value)}
            />
            <button type="button" className="settings-btn settings-btn--primary" disabled={busy} onClick={() => void addPasskey()}>
              {busy ? "Working…" : "Add passkey"}
            </button>
          </div>
        ) : (
          <p className="security__hint">Passkeys require a secure (HTTPS or localhost) browser context.</p>
        )}
        {passkeys.length === 0 ? (
          <p className="security__hint">No passkeys registered yet.</p>
        ) : (
          <div className="security__list">
            {passkeys.map((pk) => (
              <div key={pk.id} className="security__item">
                <div className="security__item-meta">
                  <span className="security__item-title">{pk.name ?? "Unnamed passkey"}</span>
                  <span className="security__item-sub">
                    {pk.deviceType} · Added {new Date(pk.createdAt).toLocaleDateString()}
                  </span>
                </div>
                <div className="security__inline">
                  <button type="button" className="settings-btn" disabled={busy} onClick={() => void rename(pk)}>
                    Rename
                  </button>
                  <button type="button" className="settings-btn" disabled={busy} onClick={() => void remove(pk)}>
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {error !== null ? <p className="security__error" role="alert">{error}</p> : null}
      </div>
    </SettingsGroup>
  );
}
