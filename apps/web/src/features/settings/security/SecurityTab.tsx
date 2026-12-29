import { MIN_PASSWORD_LENGTH, type SessionInfo } from "@tn/core/contracts";
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactElement } from "react";
import { toastStore } from "../../../common/ui/index.ts";
import { accountActions, useAccountStore } from "../../account/index.ts";
import { SettingsGroup } from "../SettingRow.tsx";
import { securityApi, type Pin } from "./api.ts";
import { PasskeysSection } from "./PasskeysSection.tsx";
import { TwoFactorSection } from "./TwoFactorSection.tsx";
import "./Security.css";

function PasswordSection({ pin }: { pin: Pin }): ReactElement {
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
        <div className="security__inline">
          <input
            className="settings-input"
            type="password"
            aria-label="Current password"
            placeholder="Current password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
          />
          <input
            className="settings-input"
            type="password"
            aria-label="New password"
            placeholder={`New password (${MIN_PASSWORD_LENGTH}+ chars)`}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
          />
          <button type="submit" className="settings-btn settings-btn--primary" disabled={busy || !currentPassword}>
            {busy ? "Saving…" : "Change password"}
          </button>
        </div>
        {error !== null ? <p className="security__error" role="alert">{error}</p> : null}
      </form>
    </SettingsGroup>
  );
}

function SessionsSection({ pin }: { pin: Pin }): ReactElement {
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await securityApi.listSessions(pin);
      setSessions(res.sessions);
    } catch {
      setError("Could not load sessions.");
    }
  }, [pin]);

  useEffect(() => {
    let active = true;
    securityApi.listSessions(pin).then(
      (res) => { if (active) setSessions(res.sessions); },
      () => { if (active) setError("Could not load sessions."); },
    );
    return () => { active = false; };
  }, [pin]);

  async function revoke(id: string): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await securityApi.revokeSession(pin, id);
      toastStore.show({ message: "Session revoked" });
      await load();
    } catch {
      setError("Could not revoke session.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsGroup title="Active sessions">
      <div className="security__list">
        {sessions.map((s) => (
          <div key={s.id} className="security__item">
            <div className="security__item-meta">
              <span className="security__item-title">
                {s.userAgent || "Unknown device"} {s.current ? <span className="security__badge">Current</span> : null}
              </span>
              <span className="security__item-sub">
                {s.ipAddress ?? "No IP"} · Expires {new Date(s.expiresAt).toLocaleDateString()}
              </span>
            </div>
            {!s.current ? (
              <button type="button" className="settings-btn" disabled={busy} onClick={() => void revoke(s.id)}>
                Revoke
              </button>
            ) : null}
          </div>
        ))}
        {error !== null ? <p className="security__error" role="alert">{error}</p> : null}
      </div>
    </SettingsGroup>
  );
}

export function SecurityTab(): ReactElement {
  const current = useAccountStore((s) => s.current);
  const [twoFactorOverride, setTwoFactorOverride] = useState<boolean | null>(null);
  const account = current?.index;
  const userId = current?.user.userId;
  const pin = useMemo<Pin | null>(() => (account !== undefined && userId !== undefined ? { account, userId } : null), [account, userId]);

  if (current === null || pin === null) return <p className="security__hint">Sign in to manage security settings.</p>;
  const twoFactorEnabled = twoFactorOverride ?? current.user.twoFactorEnabled === true;

  return (
    <div className="security">
      <PasswordSection pin={pin} />
      <PasskeysSection pin={pin} />
      <TwoFactorSection
        key={current.user.userId}
        pin={pin}
        enabled={twoFactorEnabled}
        onChanged={(next) => {
          setTwoFactorOverride(next);
          void accountActions.refreshAccounts();
        }}
      />
      <SessionsSection pin={pin} />
    </div>
  );
}
