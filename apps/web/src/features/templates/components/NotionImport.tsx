import { useId, useState, type ReactElement } from "react";
import type { PageId, TeamId, WorkspaceId } from "@tn/core/contracts";
import { CopyBlock } from "../../../common/clipboard/CopyBlock.tsx";
import type { TemplatesContext } from "../api.ts";
import { notionImportPrompt, readNotionLink, type NotionLink } from "../notionPrompt.ts";
import { DirectNotionImport } from "./DirectNotionImport.tsx";
import { TeamSelect, type TemplateTeam } from "./TeamSelect.tsx";
import "./NotionImport.css";

const NOTION_CONNECT = "https://developers.notion.com/guides/mcp/get-started-with-mcp";
const NOTION_DUPLICATE = "https://www.notion.com/help/duplicate-public-pages";

type ImportTab = "zip" | "notion-api" | "ai-guide";

export interface NotionImportProps {
  ctx?: TemplatesContext;
  workspace: { id: WorkspaceId; name: string };
  teams: readonly TemplateTeam[];
  teamId: TeamId | null;
  onPickTeam: (id: TeamId) => void;
  /** Settings → Connections of this workspace. */
  connectPath: string;
  /** False where the server offers no connector, on an address that is not secure. */
  available: boolean;
  onImportedPage?: (pageId: PageId) => void;
  onReloadSidebar?: () => void;
}

const HINTS: Record<NotionLink["kind"], string | null> = {
  empty: null,
  page: null,
  site: "This is a public page. Open it, choose Duplicate, then paste the link of your own copy.",
  invalid: "This isn't a link to a page in your Notion. Open the page there, choose Share, then Copy link. For a template, duplicate it first.",
};

function Out({ href, children }: { href: string; children: string }): ReactElement {
  return <a className="notion-import__link" href={href} target="_blank" rel="noreferrer">{children}</a>;
}

function LinkStep({ onLink }: { onLink: (link: NotionLink) => void }): ReactElement {
  const [text, setText] = useState("");
  const id = useId();
  const hint = HINTS[readNotionLink(text).kind];
  return (
    <li>
      <label className="notion-import__step" htmlFor={id}>Paste the link to your Notion page</label>
      <p>For a template from Notion&apos;s gallery, <Out href={NOTION_DUPLICATE}>duplicate it</Out> into your Notion first.</p>
      <input
        id={id}
        className="notion-import__input"
        type="url"
        inputMode="url"
        autoComplete="off"
        placeholder="https://www.notion.so/…"
        value={text}
        aria-invalid={hint !== null}
        aria-describedby={`${id}-hint`}
        onChange={(e) => {
          setText(e.target.value);
          onLink(readNotionLink(e.target.value));
        }}
      />
      <p id={`${id}-hint`} className="notion-import__hint" role="status">{hint}</p>
    </li>
  );
}

function AiGuideTab({ workspace, teams, teamId, onPickTeam, connectPath, available }: NotionImportProps): ReactElement {
  const [link, setLink] = useState<NotionLink>({ kind: "empty" });
  const team = teams.find(({ id }) => id === teamId);
  if (!available) return <p className="notion-import__intro">Importing with an AI app needs a secure address. Open Qotion over HTTPS to connect one.</p>;
  return (
    <>
      <p className="notion-import__intro">
        Your AI app, such as Claude, copies the page for you: text, databases, rows and views. Your Notion page stays as it is.
      </p>
      <ol className="notion-import__steps">
        <li>
          <p className="notion-import__step">Connect Qotion to your AI app</p>
          <p>Follow the steps in <Out href={connectPath}>Settings → Connections</Out>. Skip this if you have done it before.</p>
        </li>
        <li>
          <p className="notion-import__step">Connect Notion to the same app</p>
          <p>See <Out href={NOTION_CONNECT}>Notion&apos;s guide</Out>. Sign in to the workspace that has your page.</p>
        </li>
        <LinkStep onLink={setLink} />
        <li>
          <p className="notion-import__step">Copy this message into a new chat</p>
          <TeamSelect teams={teams} teamId={teamId} onPick={onPickTeam} />
          {link.kind === "page" && team !== undefined
            ? <CopyBlock label="Message for your AI app" text={notionImportPrompt(link.url, { origin: location.origin, workspace, team })} />
            : <p className="notion-import__waiting">The message appears here once you paste a link.</p>}
        </li>
      </ol>
      <p className="notion-import__note">
        Large pages can take a while and use a good part of your AI plan. Everything lands in one new page, so to undo the import, delete that page.
      </p>
    </>
  );
}

/** Import from Notion: upload a `.zip` export, paste a Notion URL + one-time token, or use the AI app guide. */
export function NotionImport(props: NotionImportProps): ReactElement {
  const [tab, setTab] = useState<ImportTab>(props.ctx ? "zip" : "ai-guide");
  return (
    <div className="notion-import">
      {props.ctx ? (
        <div className="notion-import__segmented notion-import__tabs" role="group" aria-label="Import method">
          <button type="button" aria-pressed={tab === "zip"} onClick={() => setTab("zip")}>Upload .zip</button>
          <button type="button" aria-pressed={tab === "notion-api"} onClick={() => setTab("notion-api")}>Notion URL + Token</button>
          <button type="button" aria-pressed={tab === "ai-guide"} onClick={() => setTab("ai-guide")}>AI App Guide</button>
        </div>
      ) : null}
      {tab === "ai-guide" || !props.ctx ? (
        <AiGuideTab {...props} />
      ) : (
        <DirectNotionImport
          key={tab}
          ctx={props.ctx}
          modeKind={tab}
          teams={props.teams}
          teamId={props.teamId}
          onPickTeam={props.onPickTeam}
          {...(props.onImportedPage ? { onImportedPage: props.onImportedPage } : {})}
          {...(props.onReloadSidebar ? { onReloadSidebar: props.onReloadSidebar } : {})}
        />
      )}
    </div>
  );
}
