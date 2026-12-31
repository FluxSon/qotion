import { MIN_PASSWORD_LENGTH, type AdminUserSummary, type UserRole } from "@tn/core/contracts";
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactElement } from "react";
import { copyText } from "../../../common/clipboard/copyText.ts";
import { ConfirmDialog, toastStore } from "../../../common/ui/index.ts";
import { accountActions, useAccountStore } from "../../account/index.ts";
import { Avatar } from "../account/Avatar.tsx";
import { SettingRow, SettingsGroup, SettingsList } from "../SettingRow.tsx";
import { adminUsersApi, type Pin } from "./api.ts";
import "./Users.css";

function generateTempPassword(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*";
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length] ?? "x").join("");
}

function RegistrationSection({ pin }: { pin: Pin }): ReactElement {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    adminUsersApi.getRegistrationSettings(pin).then(
      (res) => { if (active) setAllowed(res.allowPublicSignup); },
      (err: unknown) => { if (active) setError(err instanceof Error ? err.message : "Could not load registration setting."); },
    );
    return () => { active = false; };
  }, [pin]);

  async function toggle(next: boolean): Promise<void> {
    const previous = allowed;
    setAllowed(next);
    setBusy(true);
    setError(null);
    try {
      const res = await adminUsersApi.updateRegistrationSettings(pin, next);
      setAllowed(res.allowPublicSignup);
      toastStore.show({ message: res.allowPublicSignup ? "Public registrations enabled" : "Public registrations disabled" });
    } catch (err) {
      setAllowed(previous);
      setError(err instanceof Error ? err.message : "Could not update registration setting.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsGroup title="Registration">
      <SettingRow
        label="Allow new registrations"
        htmlFor="admin-allow-signup"
        description={
          allowed === true
            ? "Anyone can create an account on the sign-in page."
            : "Only admins and invited users can create accounts."
        }
      >
        <input
          id="admin-allow-signup"
          type="checkbox"
          role="switch"
          className="settings-switch"
          checked={allowed === true}
          disabled={busy || allowed === null}
          aria-busy={busy}
          onChange={(e) => void toggle(e.target.checked)}
        />
      </SettingRow>
      {error !== null ? <p className="admin-users__error" role="alert">{error}</p> : null}
    </SettingsGroup>
  );
}

function CreateUserForm({ pin, onCreated }: { pin: Pin; onCreated(): Promise<void> }): ReactElement {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<UserRole>("user");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (!name.trim() || !email.trim() || password.length < MIN_PASSWORD_LENGTH) {
      setError(`Provide name, email, and a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await adminUsersApi.create(pin, { name: name.trim(), email: email.trim(), password, role });
      setName("");
      setEmail("");
      setPassword("");
      setRole("user");
      toastStore.show({ message: "User created" });
      await onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create user.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsGroup title="Add user">
      <form className="admin-users__form" onSubmit={(e) => void submit(e)}>
        <SettingRow label="Full name" htmlFor="admin-create-name" description="How this person appears in workspaces">
          <input id="admin-create-name" className="settings-input" aria-label="Full name" placeholder="Ada Lovelace" value={name} onChange={(e) => setName(e.target.value)} />
        </SettingRow>
        <SettingRow label="Email" htmlFor="admin-create-email" description="Used to sign in">
          <input id="admin-create-email" className="settings-input" aria-label="Email" type="email" placeholder="ada@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
        </SettingRow>
        <SettingRow label="Role" htmlFor="admin-create-role" description="Admins can manage users and registration settings">
          <select id="admin-create-role" className="settings-select" aria-label="Role" value={role} onChange={(e) => setRole(e.target.value === "admin" ? "admin" : "user")}>
            <option value="user">User</option>
            <option value="admin">Admin</option>
          </select>
        </SettingRow>
        <SettingRow label="Temporary password" htmlFor="admin-create-password" description={`At least ${MIN_PASSWORD_LENGTH} characters`}>
          <div className="admin-users__inline">
            <input
              id="admin-create-password"
              className="settings-input"
              aria-label="Temporary password"
              type="text"
              placeholder={`${MIN_PASSWORD_LENGTH}+ chars`}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <button
              type="button"
              className="settings-btn"
              onClick={() => {
                const generated = generateTempPassword();
                setPassword(generated);
                void copyText(generated).then(() => toastStore.show({ message: "Generated password copied" }));
              }}
            >
              Generate
            </button>
          </div>
        </SettingRow>
        <div className="admin-users__submit">
          <button type="submit" className="settings-btn settings-btn--primary" disabled={busy}>
            {busy ? "Creating…" : "Create user"}
          </button>
        </div>
        {error !== null ? <p className="admin-users__error" role="alert">{error}</p> : null}
      </form>
    </SettingsGroup>
  );
}

function UserRow(props: {
  u: AdminUserSummary;
  pin: Pin;
  isSelf: boolean;
  isLastAdmin: boolean;
  busy: boolean;
  onAction(fn: () => Promise<unknown>, okMessage: string, selfAffected?: boolean): void;
  onRequestDelete(): void;
}): ReactElement {
  const { u, pin, isSelf, isLastAdmin, busy, onAction, onRequestDelete } = props;
  return (
    <li className="admin-users__row">
      <div className="admin-users__identity">
        <Avatar name={u.name} image={u.image} className="admin-users__avatar" />
        <div className="admin-users__info">
          <span className="admin-users__name">
            <span>{u.name}</span>
            {isSelf ? <span className="admin-users__self-tag"> (you)</span> : null}
            {u.twoFactorEnabled ? <span className="admin-users__badge">2FA</span> : null}
            {u.banned ? <span className="admin-users__badge admin-users__badge--danger">Banned</span> : null}
          </span>
          <span className="admin-users__sub">
            {u.email} · Joined {new Date(u.createdAt).toLocaleDateString()}
          </span>
        </div>
      </div>
      <div className="admin-users__controls">
        <select
          className="settings-select"
          aria-label={`Role for ${u.name}`}
          value={u.role}
          disabled={busy || isLastAdmin}
          title={isLastAdmin ? "Promote another admin first" : undefined}
          onChange={(e) => {
            const nextRole: UserRole = e.target.value === "admin" ? "admin" : "user";
            onAction(() => adminUsersApi.setRole(pin, u.id, nextRole), `Role updated to ${nextRole}`, isSelf && nextRole !== "admin");
          }}
        >
          <option value="user">User</option>
          <option value="admin">Admin</option>
        </select>
        <button type="button" className="settings-btn" disabled={busy || (!u.banned && isLastAdmin)} onClick={() => onAction(() => (u.banned ? adminUsersApi.unban(pin, u.id) : adminUsersApi.ban(pin, u.id)), u.banned ? "User unbanned" : "User banned", isSelf && !u.banned)}>
          {u.banned ? "Unban" : "Ban"}
        </button>
        <button type="button" className="settings-btn" disabled={busy} onClick={() => onAction(() => adminUsersApi.revokeSessions(pin, u.id), "Sessions revoked", isSelf)}>
          Revoke sessions
        </button>
        <button type="button" className="settings-btn settings-btn--danger" disabled={busy || isSelf || isLastAdmin} onClick={onRequestDelete}>
          Delete
        </button>
      </div>
    </li>
  );
}

function DeleteUserConfirm(props: {
  user: AdminUserSummary;
  onCancel(): void;
  onConfirm(): void;
}): ReactElement {
  const { user, onCancel, onConfirm } = props;
  return (
    <ConfirmDialog
      title={`Delete ${user.name}?`}
      description={`This will permanently delete "${user.email}", their personal workspace, and their private notes in shared workspaces. This cannot be undone.`}
      confirmLabel="Delete user"
      danger
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}

export function UsersTab(): ReactElement {
  const current = useAccountStore((s) => s.current);
  const [users, setUsers] = useState<AdminUserSummary[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminUserSummary | null>(null);

  const account = current?.index;
  const userId = current?.user.userId;
  const isAdmin = current?.user.role === "admin";
  const pin = useMemo<Pin | null>(() => (account !== undefined && userId !== undefined ? { account, userId } : null), [account, userId]);

  const load = useCallback(async () => {
    if (!pin || !isAdmin) return;
    try {
      const res = await adminUsersApi.list(pin);
      setUsers(res.users);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load users.");
    }
  }, [pin, isAdmin]);

  useEffect(() => {
    if (!pin || !isAdmin) return;
    let active = true;
    adminUsersApi.list(pin).then(
      (res) => { if (active) setUsers(res.users); },
      (err: unknown) => { if (active) setError(err instanceof Error ? err.message : "Could not load users."); },
    );
    return () => { active = false; };
  }, [pin, isAdmin]);

  if (!current || !pin || !isAdmin) {
    return <p className="admin-users__hint">Admin access is required to manage users.</p>;
  }

  const activeAdminCount = users.filter((u) => u.role === "admin" && !u.banned).length;

  async function runAction(fn: () => Promise<unknown>, okMessage: string, selfAffected = false): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await fn();
      toastStore.show({ message: okMessage });
      if (selfAffected) await accountActions.refreshAccounts();
      else await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="admin-users">
      <RegistrationSection pin={pin} />
      <CreateUserForm pin={pin} onCreated={load} />
      <SettingsGroup title={`Users (${users.length})`}>
        <SettingsList>
          {users.map((u) => (
            <UserRow
              key={u.id}
              u={u}
              pin={pin}
              isSelf={u.id === current.user.userId}
              isLastAdmin={u.role === "admin" && !u.banned && activeAdminCount <= 1}
              busy={busy}
              onAction={(fn, msg, selfAffected) => void runAction(fn, msg, selfAffected)}
              onRequestDelete={() => setDeleteTarget(u)}
            />
          ))}
        </SettingsList>
        {error !== null ? <p className="admin-users__error" role="alert">{error}</p> : null}
      </SettingsGroup>
      {deleteTarget !== null ? (
        <DeleteUserConfirm
          user={deleteTarget}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => {
            const target = deleteTarget;
            setDeleteTarget(null);
            void runAction(() => adminUsersApi.remove(pin, target.id), "User deleted");
          }}
        />
      ) : null}
    </div>
  );
}
