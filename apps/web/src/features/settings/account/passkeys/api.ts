import { Passkey, PasskeyCreationOptions, type PasskeyId, PasskeyList, type UserId } from "@tn/core/contracts";
import { api, type ResponseSchema } from "../../../../common/api/index.ts";
import { createPasskey } from "../../../../common/webauthn/passkey.ts";

const PATH = "/api/v1/me/passkeys";
const EmptyResponse: ResponseSchema<void> = { parse: () => undefined };

export interface PasskeysContext {
  account: number;
  userId: UserId;
}

export interface PasskeysApi {
  list(ctx: PasskeysContext): Promise<readonly Passkey[]>;
  /** Shows the browser's prompt, then stores the new passkey */
  add(ctx: PasskeysContext): Promise<void>;
  rename(ctx: PasskeysContext, id: PasskeyId, name: string): Promise<Passkey>;
  remove(ctx: PasskeysContext, id: PasskeyId): Promise<void>;
}

export const passkeysApi: PasskeysApi = {
  list: async (ctx) => (await api().client.get(PATH, PasskeyList, ctx)).items,
  add: async (ctx) => {
    const response = await createPasskey(() => api().client.send("POST", `${PATH}/options`, {}, PasskeyCreationOptions, ctx));
    await api().client.send("POST", PATH, { response }, EmptyResponse, ctx);
  },
  rename: (ctx, id, name) => api().client.send("PATCH", `${PATH}/${id}`, { name }, Passkey, ctx),
  remove: (ctx, id) => api().client.send("DELETE", `${PATH}/${id}`, {}, EmptyResponse, ctx),
};
