import type { Passkey, PasskeyId } from "@tn/core/contracts";
import { ApiError } from "../../../../common/api/index.ts";
import { passkeyErrorText } from "../../../../common/webauthn/passkey.ts";
import { passkeysApi, type PasskeysApi, type PasskeysContext } from "./api.ts";

export interface PasskeysState {
  /** Null until the first load answers */
  items: readonly Passkey[] | null;
  /** The action in flight; one at a time, because each may need the user's fingerprint */
  busy: "add" | "rename" | "remove" | null;
  error: string | null;
}

export interface PasskeysStore {
  getState(): PasskeysState;
  subscribe(listener: () => void): () => void;
  actions: {
    /** Shows `ctx`'s passkeys and drops whatever another account left */
    load(ctx: PasskeysContext): Promise<void>;
    /** These resolve to whether it worked; the reason is in `error` */
    add(): Promise<boolean>;
    rename(id: PasskeyId, name: string): Promise<boolean>;
    remove(id: PasskeyId): Promise<boolean>;
  };
}

const INITIAL: PasskeysState = { items: null, busy: null, error: null };

const FAILED_TEXT = {
  load: "Couldn't load your passkeys. Try again.",
  add: "Couldn't add the passkey. Try again.",
  rename: "Couldn't rename the passkey. Try again.",
  remove: "Couldn't remove the passkey. Try again.",
} as const;

export function createPasskeysStore(api: PasskeysApi = passkeysApi): PasskeysStore {
  let state = INITIAL;
  let ctx: PasskeysContext | null = null;
  const listeners = new Set<() => void>();
  const setState = (patch: Partial<PasskeysState>): void => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };

  async function run(action: "add" | "rename" | "remove", go: (ctx: PasskeysContext) => Promise<unknown>): Promise<boolean> {
    const started = ctx;
    if (started === null || state.busy !== null) return false;
    setState({ busy: action, error: null });
    let error: string | null = null;
    let items: readonly Passkey[] | null = null;
    try {
      await go(started).catch((err: unknown) => {
        // Already gone (removed in another tab): the fresh list below shows it
        if (!(action === "remove" && err instanceof ApiError && err.code === "NOT_FOUND")) throw err;
      });
      items = await api.list(started);
    } catch (err) {
      error = passkeyErrorText(err) ?? FAILED_TEXT[action];
    }
    if (ctx !== started) return false;
    setState({ busy: null, error, ...(items === null ? {} : { items }) });
    return error === null;
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    actions: {
      async load(next) {
        ctx = next;
        setState(INITIAL);
        try {
          const items = await api.list(next);
          if (ctx === next) setState({ items });
        } catch {
          if (ctx === next) setState({ error: FAILED_TEXT.load });
        }
      },
      add: () => run("add", (c) => api.add(c)),
      rename: (id, name) => run("rename", (c) => api.rename(c, id, name)),
      remove: (id) => run("remove", (c) => api.remove(c, id)),
    },
  };
}

export const passkeysStore = createPasskeysStore();
