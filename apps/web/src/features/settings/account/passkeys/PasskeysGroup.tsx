import type { Passkey, UserId } from "@tn/core/contracts";
import { useEffect, useState, type ReactElement } from "react";
import { ConfirmDialog, toastStore } from "../../../../common/ui/index.ts";
import { SettingRow, SettingsBanner, SettingsGroup, SettingsList } from "../../SettingRow.tsx";
import { PasskeyRow } from "./PasskeyRow.tsx";
import { passkeysStore } from "./store.ts";
import { usePasskeysStore } from "./useStore.ts";
import "./Passkeys.css";

export function PasskeysGroup({ account, userId }: { account: number; userId: UserId }): ReactElement {
  const items = usePasskeysStore((s) => s.items);
  const busy = usePasskeysStore((s) => s.busy);
  const error = usePasskeysStore((s) => s.error);
  const [removing, setRemoving] = useState<Passkey | null>(null);
  const { actions } = passkeysStore;

  useEffect(() => {
    void actions.load({ account, userId });
  }, [actions, account, userId]);

  async function add(): Promise<void> {
    if (await actions.add()) toastStore.show({ message: "Passkey added" });
  }

  return (
    <div className="passkeys">
      <SettingsGroup title="Passkeys">
        <SettingRow
          label="Sign in with a passkey"
          description="Use your fingerprint, face or device PIN. Add one on a second device, so losing the first doesn't lock you out."
        >
          <button type="button" className="settings-btn" disabled={items === null || busy !== null} onClick={() => void add()}>
            {busy === "add" ? "Waiting for your passkey…" : "Add passkey"}
          </button>
        </SettingRow>
        {error !== null && items === null ? (
          <SettingsBanner onRetry={() => void actions.load({ account, userId })}>{error}</SettingsBanner>
        ) : null}
        {error !== null && items !== null ? (
          <p className="passkeys__error" role="alert">
            {error}
          </p>
        ) : null}
        {items !== null && items.length > 0 ? (
          <SettingsList>
            {items.map((passkey) => (
              <PasskeyRow
                key={passkey.id}
                passkey={passkey}
                disabled={busy !== null}
                onRename={(name) => actions.rename(passkey.id, name)}
                onRemove={() => setRemoving(passkey)}
              />
            ))}
          </SettingsList>
        ) : null}
      </SettingsGroup>
      {removing !== null ? (
        <ConfirmDialog
          title="Remove passkey?"
          description={removalText(removing)}
          confirmLabel="Remove"
          danger
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            setRemoving(null);
            void actions.remove(removing.id);
          }}
        />
      ) : null}
    </div>
  );
}

function removalText({ name, host, usable }: Passkey): string {
  if (usable) return `"${name}" will no longer sign you in. Devices that are signed in now stay signed in.`;
  return `"${name}" works only at ${host}, so nothing changes here. If this server moves back there, the passkey will no longer sign you in.`;
}
