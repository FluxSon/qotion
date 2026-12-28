import { Meta } from "@tn/core/contracts";
import type { FastifyPluginAsync } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { AuthCapabilities } from "../infra/auth/port.ts";
import { routeSchema } from "./route-doc.ts";

export interface MetaOptions {
  version: string;
  capabilities: AuthCapabilities;
  hasAnyUser?: () => Promise<boolean>;
  getAllowPublicSignup?: () => Promise<boolean>;
}

/** Exposes server version, protocol version, and enabled capabilities at `GET /api/v1/meta`. */
export const metaPlugin: FastifyPluginAsync<MetaOptions> = async (app, opts) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    "/api/v1/meta",
    {
      schema: routeSchema({
        operationId: "getMeta",
        summary: "API metadata and capabilities",
        description: "Returns server version, protocol version, minimum supported client version, and enabled capabilities.",
        tags: ["meta"],
        auth: "public",
        response: {
          status: 200,
          schema: Meta,
          description: "Server metadata",
          example: {
            serverVersion: "0.1.0",
            protocol: 1,
            minClientVersion: "0.0.0",
            capabilities: {
              google: false,
              testAuth: false,
              emailPassword: true,
              passkey: true,
              twoFactor: true,
              allowSignup: false,
              needsBootstrap: false,
            },
          },
        },
        errors: [],
      }),
    },
    async () => {
      const needsBootstrap = opts.hasAnyUser ? !(await opts.hasAnyUser()) : false;
      const allowSignup = opts.getAllowPublicSignup
        ? await opts.getAllowPublicSignup()
        : (opts.capabilities.allowSignup ?? false);
      return {
        serverVersion: opts.version,
        protocol: 1 as const,
        minClientVersion: "0.0.0",
        capabilities: {
          ...opts.capabilities,
          allowSignup,
          needsBootstrap,
        },
      };
    },
  );
};
