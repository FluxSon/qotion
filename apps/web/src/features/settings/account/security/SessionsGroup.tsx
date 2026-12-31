import type { SessionInfo } from "@tn/core/contracts";
import { useCallback, useEffect, useState, type ReactElement } from "react";
import { toastStore } from "../../../../common/ui/index.ts";
import { SettingsGroup, SettingsList } from "../../SettingRow.tsx";
import { securityApi, type Pin } from "./api.ts";

export function SessionsGroup({ pin }: { pin: Pin }): ReactElement {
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
      {sessions.length > 0 ? (
        <SettingsList>
          {sessions.map((s) => (
            <li key={s.id}>
              <div className="security__item-meta">
                <span className="security__item-title">
                  <span>{s.userAgent || "Unknown device"}</span>
                  {s.current ? <span className="security__badge security__badge--on">Current</span> : null}
                </span>
                <span className="security__item-sub">
                  {s.ipAddress ?? "No IP"} · Expires {new Date(s.expiresAt).toLocaleDateString()}
                </span>
              </div>
              {!s.current ? (
                <button
                  type="button"
                  className="settings-btn settings-btn--danger"
                  disabled={busy}
                  onClick={() => void revoke(s.id)}
                >
                  Revoke
                </button>
              ) : null}
            </li>
          ))}
        </SettingsList>
      ) : null}
      {error !== null ? <p className="security__error" role="alert">{error}</p> : null}
    </SettingsGroup>
  );
}
