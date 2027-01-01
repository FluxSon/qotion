import type { ImportBatchStatusResponse, ImportMode, ImportPreviewResponse, PageId, TeamId } from "@tn/core/contracts";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { toastStore } from "../../../common/ui/index.ts";
import { offerUndo } from "../../../common/undo/index.ts";
import { notionImportApi, type TemplatesContext } from "../api.ts";
import { templatesStore } from "../store.ts";
import { ImportPreviewTree } from "./ImportPreviewTree.tsx";
import { TeamSelect, type TemplateTeam } from "./TeamSelect.tsx";
import "./DirectNotionImport.css";

export interface DirectNotionImportProps {
  ctx: TemplatesContext;
  modeKind: "zip" | "notion-api";
  teams: readonly TemplateTeam[];
  teamId: TeamId | null;
  onPickTeam: (id: TeamId) => void;
  onImportedPage?: (pageId: PageId) => void;
  onReloadSidebar?: () => void;
}

async function pollUntilDone(
  ctx: TemplatesContext,
  batchId: ImportBatchStatusResponse["batchId"],
  o: { signal: AbortSignal; onProgress: (res: ImportBatchStatusResponse) => void },
): Promise<ImportBatchStatusResponse> {
  for (let i = 0; i < 120; i++) {
    if (o.signal.aborted) throw new DOMException("Aborted", "AbortError");
    const status = await notionImportApi.getStatus(ctx, batchId);
    if (!o.signal.aborted) o.onProgress(status);
    if (status.status === "completed" || status.status === "failed" || status.status === "undone") return status;
    await new Promise((r) => setTimeout(r, 750));
  }
  throw new Error("Import is still running in the background. Check back shortly.");
}

function showUndoFeedback(o: {
  ctx: TemplatesContext;
  batchId: ImportBatchStatusResponse["batchId"];
  title: string;
  final: ImportBatchStatusResponse;
  onReloadSidebar?: (() => void) | undefined;
}): void {
  const { ctx, batchId, title, final, onReloadSidebar } = o;
  const runUndo = async () => {
    try {
      await notionImportApi.undo(ctx, batchId);
      toastStore.show({ message: "Import undone" });
      if (final.rootPageId !== null) onReloadSidebar?.();
      else await templatesStore.load(ctx);
    } catch {
      toastStore.show({ message: "Could not undo import." });
    }
  };
  if (final.rootPageId !== null) {
    offerUndo({ pageId: final.rootPageId, message: `Imported “${title}”`, run: runUndo });
    return;
  }
  toastStore.show({ message: `Saved template “${title}”`, action: { label: "Undo", onAction: () => void runUndo() } });
}

function SourceInputs(props: {
  modeKind: "zip" | "notion-api";
  busy: boolean;
  url: string;
  token: string;
  hasPreview: boolean;
  onUrl(v: string): void;
  onToken(v: string): void;
  onZipFile(file: File | undefined): void;
  onApiPreview(): void;
}): ReactElement {
  if (props.modeKind === "zip") {
    return (
      <div className="notion-import__field">
        <label className="notion-import__step" htmlFor="notion-zip-input">Upload a Notion export (.zip)</label>
        <p>In Notion, choose <strong>Export → Markdown &amp; CSV</strong> (include subpages) and upload the ZIP here.</p>
        <input id="notion-zip-input" className="notion-import__file" type="file" accept=".zip,application/zip" disabled={props.busy} onChange={(e) => props.onZipFile(e.target.files?.[0])} />
      </div>
    );
  }
  return (
    <div className="notion-import__field">
      <label className="notion-import__step" htmlFor="notion-api-url">Notion page URL</label>
      <input id="notion-api-url" className="notion-import__input" type="url" placeholder="https://www.notion.so/…" value={props.url} onChange={(e) => props.onUrl(e.target.value)} />
      <label className="notion-import__step" htmlFor="notion-api-token">One-time integration token</label>
      <p>Used once during import and never stored or logged.</p>
      <input id="notion-api-token" className="notion-import__input" type="password" placeholder="secret_…" value={props.token} onChange={(e) => props.onToken(e.target.value)} />
      <div className="notion-import__actions">
        <button type="button" className="notion-import__btn" disabled={props.busy || !props.url.trim() || !props.token.trim()} onClick={props.onApiPreview}>
          {props.busy && !props.hasPreview ? "Loading preview…" : "Preview page"}
        </button>
      </div>
    </div>
  );
}

function buttonLabel(busy: boolean, progress: ImportBatchStatusResponse | null, importMode: ImportMode): string {
  if (busy) return progress ? `Importing (${progress.progress.done}/${progress.progress.total})…` : "Starting…";
  return importMode === "template" ? "Save template" : "Import";
}

function buildStartBody(o: {
  modeKind: "zip" | "notion-api";
  importMode: ImportMode;
  teamId: TeamId | null;
  preview: ImportPreviewResponse;
  url: string;
  token: string;
}) {
  return {
    source: o.modeKind,
    mode: o.importMode,
    ...(o.importMode === "pages" && o.teamId ? { teamId: o.teamId } : {}),
    ...(o.modeKind === "zip" && o.preview.stagingId ? { stagingId: o.preview.stagingId } : {}),
    ...(o.modeKind === "notion-api" ? { url: o.url.trim(), token: o.token.trim() } : {}),
    ...(o.importMode === "template" ? { templateTitle: o.preview.title } : {}),
  };
}

export function DirectNotionImport(props: DirectNotionImportProps): ReactElement {
  const { ctx, modeKind, teams, teamId, onPickTeam, onImportedPage, onReloadSidebar } = props;
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [preview, setPreview] = useState<ImportPreviewResponse | null>(null);
  const [importMode, setImportMode] = useState<ImportMode>("pages");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ImportBatchStatusResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  async function runBusy(fn: () => Promise<void>, fallback: string): Promise<void> {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) setError(err instanceof Error ? err.message : fallback);
    } finally { setBusy(false); }
  }

  const handleZipFile = (file: File | undefined) => {
    if (!file) return;
    setPreview(null);
    setProgress(null);
    void runBusy(async () => setPreview(await notionImportApi.previewZip(ctx, file)), "Could not read ZIP file.");
  };

  const handleApiPreview = () => {
    setPreview(null);
    setProgress(null);
    void runBusy(async () => setPreview(await notionImportApi.previewApi(ctx, { url: url.trim(), token: token.trim() })), "Could not preview Notion page.");
  };

  const handleStart = () => {
    if (!preview) return;
    setProgress(null);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    void runBusy(async () => {
      const started = await notionImportApi.start(ctx, buildStartBody({ modeKind, importMode, teamId, preview, url, token }));
      setToken("");
      const final = await pollUntilDone(ctx, started.batchId, { signal: controller.signal, onProgress: setProgress });
      if (final.status === "failed") throw new Error(final.error ?? "Import failed.");
      showUndoFeedback({ ctx, batchId: started.batchId, title: preview.title, final, onReloadSidebar });
      if (importMode === "template") {
        await templatesStore.load(ctx);
        if (final.templateId) templatesStore.show({ kind: "template", id: final.templateId });
      } else {
        templatesStore.close();
        if (final.rootPageId) onImportedPage?.(final.rootPageId);
      }
    }, "Import failed.");
  };

  return (
    <div className="notion-import__direct">
      <SourceInputs modeKind={modeKind} busy={busy} url={url} token={token} hasPreview={preview !== null} onUrl={setUrl} onToken={setToken} onZipFile={handleZipFile} onApiPreview={handleApiPreview} />
      {preview ? (
        <>
          <ImportPreviewTree preview={preview} />
          <div className="notion-import__options">
            <div className="notion-import__segmented" role="group" aria-label="Import mode">
              <button type="button" aria-pressed={importMode === "pages"} onClick={() => setImportMode("pages")}>Import as pages</button>
              <button type="button" aria-pressed={importMode === "template"} onClick={() => setImportMode("template")}>Save as workspace template</button>
            </div>
            {importMode === "pages" ? <TeamSelect teams={teams} teamId={teamId} disabled={busy} onPick={onPickTeam} /> : null}
          </div>
          <div className="notion-import__actions">
            <button type="button" className="notion-import__btn notion-import__btn--primary" disabled={busy || (importMode === "pages" && teamId === null)} onClick={handleStart}>
              {buttonLabel(busy, progress, importMode)}
            </button>
          </div>
        </>
      ) : null}
      {error !== null ? <p className="notion-import__hint" role="alert">{error}</p> : null}
    </div>
  );
}
