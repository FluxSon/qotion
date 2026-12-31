import { MIN_PASSWORD_LENGTH } from "@tn/core/contracts";
import { useState, type FormEvent, type ReactElement } from "react";
import { toastStore } from "../../../../common/ui/index.ts";
import { SettingRow, SettingsGroup } from "../../SettingRow.tsx";
import { securityApi, type Pin } from "./api.ts";

export function PasswordGroup({ pin }: { pin: Pin }): ReactElement {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setError(`New password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await securityApi.changePassword(pin, { currentPassword, newPassword });
      setCurrentPassword("");
      setNewPassword("");
      toastStore.show({ message: "Password updated" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update password.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsGroup title="Password">
      <form className="security__form" onSubmit={(e) => void onSubmit(e)}>
        <SettingRow
          label="Current password"
          htmlFor="security-current-password"
          description="Confirm your existing password"
        >
          <input
            id="security-current-password"
            className="settings-input"
            type="password"
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
          />
        </SettingRow>
        <SettingRow
          label="New password"
          htmlFor="security-new-password"
          description={`At least ${MIN_PASSWORD_LENGTH} characters`}
        >
          <input
            id="security-new-password"
            className="settings-input"
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
          />
          <button
            type="submit"
            className="settings-btn settings-btn--primary"
            disabled={busy || !currentPassword}
          >
            {busy ? "Saving…" : "Change password"}
          </button>
        </SettingRow>
        {error !== null ? <p className="security__error" role="alert">{error}</p> : null}
      </form>
    </SettingsGroup>
  );
}
