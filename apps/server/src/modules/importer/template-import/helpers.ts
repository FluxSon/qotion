import type {
  DocBlock,
  ImportBlock,
  ImportInline,
  InlineContent,
} from "@tn/core/contracts";
import type { BlockSpec, TemplateSpec } from "../../content/index.ts";
import type { ApiPageTreeResult } from "../sources/notion-api/page-tree.ts";
import { notionMarkdownToBlocks } from "../sources/notion-markdown.ts";
import type { IngestedAsset } from "./exec-zip.ts";

const LOCAL_IMAGE_RE = /^!\[([^\]]*)\]\(([^)\s]+)\)$/;

function safeDecode(uri: string): string {
  try {
    return decodeURIComponent(uri);
  } catch {
    return uri;
  }
}

function findIngestedAsset(ref: string, ingested: ReadonlyMap<string, IngestedAsset>): IngestedAsset | null {
  if (/^https?:\/\//i.test(ref) || ref.startsWith("data:")) return null;
  const decoded = safeDecode(ref).replace(/^\.\//, "");
  for (const [assetPath, info] of ingested.entries()) {
    if (assetPath === decoded || assetPath.endsWith(`/${decoded}`)) return info;
  }
  return null;
}

function toInline(items: readonly ImportInline[] | undefined): InlineContent {
  const out: InlineContent = [];
  for (const item of items ?? []) {
    if (item.type === "text") {
      out.push({
        type: "text",
        text: item.text,
        styles: {
          ...(item.bold ? { bold: true } : {}),
          ...(item.italic ? { italic: true } : {}),
          ...(item.code ? { code: true } : {}),
          ...(item.strike ? { strike: true } : {}),
        },
      });
    } else {
      out.push({
        type: "link",
        href: item.href,
        content: item.content.map((t) => ({ type: "text", text: t.text, styles: {} })),
      });
    }
  }
  return out;
}

function isSafeImageUrl(raw: string): boolean {
  if (raw.startsWith("/api/v1/files/")) return true;
  try {
    return new URL(raw).protocol === "https:";
  } catch {
    return false;
  }
}

function convertSpecialBlock(b: ImportBlock, id: string, children: DocBlock[]): DocBlock | null {
  if (b.type === "divider") return { id, type: "divider", children };
  if (b.type === "heading") return { id, type: "heading", props: { level: b.level ?? 1 }, content: toInline(b.content), children };
  if (b.type === "checkListItem") return { id, type: "checkListItem", props: { checked: b.checked ?? false }, content: toInline(b.content), children };
  if (b.type === "callout") return { id, type: "callout", props: { icon: b.icon ?? "💡" }, content: toInline(b.content), children };
  if (b.type === "image" && b.image && isSafeImageUrl(b.image.url)) {
    return { id, type: "image", props: { url: b.image.url, caption: b.image.caption ?? "" }, children };
  }
  return null;
}

export function importBlocksToDocBlocks(blocks: readonly ImportBlock[], newId: () => string): DocBlock[] {
  return blocks.map((b): DocBlock => {
    const id = newId();
    const children = b.children ? importBlocksToDocBlocks(b.children, newId) : [];
    const special = convertSpecialBlock(b, id, children);
    if (special) return special;
    if (b.type === "bulletListItem" || b.type === "numberedListItem" || b.type === "paragraph") {
      return { id, type: b.type, content: toInline(b.content), children };
    }
    return { id, type: "paragraph", content: toInline(b.content), children };
  });
}

/** Converts ZIP Markdown to `DocBlock[]`, replacing local image refs in-place with ingested file URLs. */
export function markdownToDocBlocksWithAssets(
  markdown: string,
  ingested: ReadonlyMap<string, IngestedAsset>,
  newId: () => string,
): DocBlock[] {
  const blocks: DocBlock[] = [];
  let mdBuffer: string[] = [];

  const flush = (): void => {
    const text = mdBuffer.join("\n").trim();
    mdBuffer = [];
    if (text) blocks.push(...importBlocksToDocBlocks(notionMarkdownToBlocks(text), newId));
  };

  for (const line of markdown.replace(/\r\n/g, "\n").split("\n")) {
    const match = line.trim().match(LOCAL_IMAGE_RE);
    const asset = match ? findIngestedAsset(match[2] ?? "", ingested) : null;
    if (asset && match) {
      flush();
      if (asset.isInlineImage) {
        blocks.push({ id: newId(), type: "image", props: { url: asset.url, caption: match[1] || asset.caption }, children: [] });
      }
      continue;
    }
    mdBuffer.push(line);
  }
  flush();
  return blocks;
}

function inlinePlainText(items: readonly ImportInline[] | undefined): string {
  return (items ?? [])
    .map((item) => (item.type === "text" ? item.text : item.content.map((t) => t.text).join("")))
    .join("");
}

function importBlockToSpec(b: ImportBlock): BlockSpec | null {
  if (b.type === "divider") return { type: "divider" };
  const text = inlinePlainText(b.content);
  if (b.type === "heading") return { type: "heading", level: b.level ?? 1, text };
  if (b.type === "checkListItem") return { type: "checkListItem", checked: b.checked ?? false, text };
  if (b.type === "callout") return { type: "callout", icon: b.icon ?? "💡", color: "gray", text };
  if (b.type === "bulletListItem" || b.type === "numberedListItem" || b.type === "paragraph") {
    return { type: b.type, text };
  }
  return null;
}

/** Converts a Notion API page tree into a reusable `TemplateSpec`. */
export function apiTreeToTemplateSpec(
  tree: ApiPageTreeResult,
  opts: { id: string; title?: string; description?: string },
): TemplateSpec {
  const blocks = tree.blocks.flatMap((b) => importBlockToSpec(b) ?? []);
  return {
    id: opts.id,
    version: 1,
    description: (opts.description ?? "Imported from Notion via API").slice(0, 2_000),
    category: "Custom",
    page: {
      title: (opts.title ?? tree.title).slice(0, 200) || "Untitled",
      icon: tree.icon ?? "📄",
      cover: "mist",
      blocks,
    },
  };
}
