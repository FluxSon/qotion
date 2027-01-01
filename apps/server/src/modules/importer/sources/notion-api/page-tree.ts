import { z } from "zod";
import type { ImportPreviewNode, ImportPreviewResponse } from "@tn/core/contracts";
import type { Fetch } from "../../../../infra/fetch/port.ts";
import { AppError } from "../../../../errors.ts";
import { loadPageBlocks } from "./blocks.ts";
import { createNotionClient } from "./client.ts";
import { extractPlainText, normalizeNotionId } from "./rows.ts";

const ID_HEX_RE = /([0-9a-f]{32})/i;
const UUID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

/** Extracts a 32-hex Notion page or database ID from a Notion URL or raw ID. */
export function extractNotionId(urlOrId: string): string {
  const trimmed = urlOrId.trim();
  const uuid = trimmed.match(UUID_RE);
  if (uuid?.[1]) return normalizeNotionId(uuid[1]);
  try {
    const u = new URL(trimmed);
    const pathHex = u.pathname.match(ID_HEX_RE);
    if (pathHex?.[1]) return normalizeNotionId(pathHex[1]);
    const param = u.searchParams.get("p") ?? u.searchParams.get("v");
    const paramHex = param?.match(ID_HEX_RE);
    if (paramHex?.[1]) return normalizeNotionId(paramHex[1]);
  } catch {
    const rawHex = trimmed.match(ID_HEX_RE);
    if (rawHex?.[1]) return normalizeNotionId(rawHex[1]);
  }
  throw new AppError("VALIDATION_FAILED", "Could not find a Notion page or database ID in that URL");
}

const PageTitleSchema = z.looseObject({
  id: z.string(),
  properties: z.record(z.string(), z.looseObject({ type: z.string(), title: z.unknown().optional() })).optional(),
  icon: z.looseObject({ type: z.string(), emoji: z.string().optional() }).nullable().optional(),
});

function titleOfPage(raw: unknown): string {
  const parsed = PageTitleSchema.safeParse(raw);
  if (!parsed.success || !parsed.data.properties) return "Untitled";
  for (const prop of Object.values(parsed.data.properties)) {
    if (prop.type === "title") {
      const text = extractPlainText(prop.title);
      if (text) return text;
    }
  }
  return "Untitled";
}

function emojiOfPage(raw: unknown): string | null {
  const parsed = PageTitleSchema.safeParse(raw);
  if (!parsed.success || parsed.data.icon?.type !== "emoji") return null;
  return parsed.data.icon.emoji ?? null;
}

export interface ApiPageTreeResult {
  notionId: string;
  title: string;
  icon: string | null;
  blocks: Awaited<ReturnType<typeof loadPageBlocks>>;
  preview: ImportPreviewResponse;
}

/** Loads a Notion page's title, icon, and blocks for dry-run preview or background import. */
export async function loadNotionApiPageTree(opts: {
  fetch: Fetch;
  token: string;
  apiBase: string;
  url: string;
}): Promise<ApiPageTreeResult> {
  const notionId = extractNotionId(opts.url);
  const client = createNotionClient({ fetch: opts.fetch, token: opts.token, apiBase: opts.apiBase });
  const warnings: string[] = [];

  let title: string;
  let icon: string | null = null;
  try {
    const page = await client.getPage(notionId);
    title = titleOfPage(page);
    icon = emojiOfPage(page);
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    const db = await client.getDatabase(notionId);
    title = extractPlainText(db.title) || "Notion Database";
  }

  const blocks = await loadPageBlocks(client, notionId);
  const unsupportedCount = blocks.filter((b) => b.type === "unsupported").length;
  if (unsupportedCount > 0) {
    warnings.push(`${unsupportedCount} Notion block(s) are not directly supported and will be imported as plain text or skipped.`);
  }

  const root: ImportPreviewNode = {
    title,
    kind: "page",
    icon,
    assetCount: blocks.filter((b) => b.type === "image").length,
    children: [],
  };

  return {
    notionId,
    title,
    icon,
    blocks,
    preview: {
      source: "notion-api",
      title,
      root,
      pageCount: 1,
      databaseCount: 0,
      assetCount: root.assetCount ?? 0,
      warnings,
    },
  };
}
