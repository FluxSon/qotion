import {
  ImportBatchStatusResponse,
  ImportPreviewResponse,
  ListPageTemplatesResponse,
  PageDetail,
  PageResponse,
  RestorePageResponse,
  StartTemplateImportResponse,
  TrashPageResponse,
  UndoImportResponse,
  type ApplyPageTemplateBody,
  type ImportBatchId,
  type NotionApiPreviewBody,
  type PageId,
  type PageTemplateId,
  type StartTemplateImportBody,
  type UserId,
  type WorkspaceId,
} from "@tn/core/contracts";
import { api, requireOnline, type MutationOp } from "../../common/api/index.ts";
import { randomUuid } from "../../common/id/randomUuid.ts";

export interface TemplatesContext {
  account: number;
  userId: UserId;
  workspaceId: WorkspaceId;
}

export interface ApplyRequest {
  templateId: PageTemplateId;
  body: ApplyPageTemplateBody;
  clientMutationId: string;
}

/** The REST calls of the gallery; tests inject a fake. */
export interface TemplatesApi {
  list(ctx: TemplatesContext, zone: string): Promise<ListPageTemplatesResponse>;
  apply(ctx: TemplatesContext, request: ApplyRequest): Promise<PageResponse>;
  /** The server's word that nobody has given the page a title, icon, cover or subpage. */
  isEmpty(ctx: TemplatesContext, pageId: PageId): Promise<boolean>;
  trash(ctx: TemplatesContext, pageId: PageId): Promise<unknown>;
  restore(ctx: TemplatesContext, pageId: PageId): Promise<unknown>;
  deleteTemplate?(ctx: TemplatesContext, templateId: PageTemplateId): Promise<void>;
}

const base = ({ workspaceId }: TemplatesContext): string => `/api/v1/workspaces/${workspaceId}`;

const post = (ctx: TemplatesContext, op: Pick<MutationOp, "kind" | "path" | "body" | "clientMutationId">): MutationOp => ({
  ...op,
  method: "POST",
  account: ctx.account,
  userId: ctx.userId,
  workspaceId: ctx.workspaceId,
});

export const templatesApi: TemplatesApi = {
  list: (ctx, zone) =>
    api().client.get(`${base(ctx)}/page-templates?${new URLSearchParams({ zone })}`, ListPageTemplatesResponse, { account: ctx.account }),

  apply: (ctx, { templateId, body, clientMutationId }) =>
    requireOnline(
      api().gateway.mutate(post(ctx, { kind: "page.create", path: `${base(ctx)}/page-templates/${templateId}/pages`, body, clientMutationId }), PageResponse),
    ),

  isEmpty: async (ctx, pageId) => {
    const { page, hasChildren } = await api().client.get(`${base(ctx)}/pages/${pageId}`, PageDetail, { account: ctx.account, fresh: true });
    return hasChildren === false && page.title === "" && page.icon === null && page.cover == null && page.trashedAt === null;
  },

  trash: (ctx, pageId) =>
    requireOnline(
      api().gateway.mutate(post(ctx, { kind: "page.trash", path: `${base(ctx)}/pages/${pageId}/trash`, body: {}, clientMutationId: randomUuid() }), TrashPageResponse),
    ),

  restore: (ctx, pageId) =>
    requireOnline(
      api().gateway.mutate(post(ctx, { kind: "page.restore", path: `${base(ctx)}/pages/${pageId}/restore`, body: {}, clientMutationId: randomUuid() }), RestorePageResponse),
    ),

  deleteTemplate: async (ctx, templateId) => {
    await requireOnline(
      fetch(`${base(ctx)}/page-templates/${templateId}`, {
        method: "DELETE",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-tn-account": String(ctx.account),
          "x-tn-user": ctx.userId,
        },
        body: "{}",
      }).then((res) => {
        if (!res.ok) throw new Error(`Could not delete template (${res.status})`);
      }),
    );
  },
};

async function postJson<T>(
  req: { ctx: TemplatesContext; path: string; body: unknown; schema: { parse(data: unknown): T } },
): Promise<T> {
  const { ctx, path, body, schema } = req;
  const res = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "content-type": "application/json",
      "x-tn-account": String(ctx.account),
      "x-tn-user": ctx.userId,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const json: unknown = await res.json().catch(() => null);
    const errObj = typeof json === "object" && json !== null && "error" in json ? json.error : null;
    const msg = typeof errObj === "object" && errObj !== null && "message" in errObj && typeof errObj.message === "string"
      ? errObj.message
      : `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return schema.parse(await res.json());
}

export const notionImportApi = {
  async previewZip(ctx: TemplatesContext, file: File): Promise<ImportPreviewResponse> {
    return requireOnline(
      fetch(`${base(ctx)}/imports/notion/zip/preview`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/zip",
          "x-tn-account": String(ctx.account),
          "x-tn-user": ctx.userId,
        },
        body: file,
      }).then(async (res) => {
        if (!res.ok) {
          const json: unknown = await res.json().catch(() => null);
          const errObj = typeof json === "object" && json !== null && "error" in json ? json.error : null;
          const msg = typeof errObj === "object" && errObj !== null && "message" in errObj && typeof errObj.message === "string"
            ? errObj.message
            : `Upload failed (${res.status})`;
          throw new Error(msg);
        }
        return ImportPreviewResponse.parse(await res.json());
      }),
    );
  },

  previewApi: (ctx: TemplatesContext, body: NotionApiPreviewBody) =>
    requireOnline(postJson({ ctx, path: `${base(ctx)}/imports/notion/api/preview`, body, schema: ImportPreviewResponse })),

  start: (ctx: TemplatesContext, body: StartTemplateImportBody) =>
    requireOnline(postJson({ ctx, path: `${base(ctx)}/imports/notion/start`, body, schema: StartTemplateImportResponse })),

  getStatus: (ctx: TemplatesContext, batchId: ImportBatchId) =>
    api().client.get(`${base(ctx)}/imports/notion/${batchId}`, ImportBatchStatusResponse, { account: ctx.account, fresh: true }),

  undo: (ctx: TemplatesContext, batchId: ImportBatchId) =>
    requireOnline(postJson({ ctx, path: `${base(ctx)}/imports/notion/${batchId}/undo`, body: {}, schema: UndoImportResponse })),
};
