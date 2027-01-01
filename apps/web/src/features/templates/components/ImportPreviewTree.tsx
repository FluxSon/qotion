import type { ImportPreviewNode, ImportPreviewResponse } from "@tn/core/contracts";
import type { ReactElement } from "react";
import "./ImportPreviewTree.css";

function NodeItem({ node }: { node: ImportPreviewNode }): ReactElement {
  return (
    <li className="notion-import__tree-item">
      <div className="notion-import__tree-row">
        <span className="notion-import__tree-kind">{node.kind === "database" ? "🗂️" : "📄"}</span>
        <span className="notion-import__tree-title">{node.title}</span>
        {node.kind === "database" && node.rowCount !== undefined ? (
          <span className="notion-import__tree-meta">{node.rowCount} rows</span>
        ) : null}
        {node.assetCount !== undefined && node.assetCount > 0 ? (
          <span className="notion-import__tree-meta">{node.assetCount} files</span>
        ) : null}
      </div>
      {node.properties && node.properties.length > 0 ? (
        <div className="notion-import__props">
          {node.properties.map((p, idx) => (
            <span key={`${p.name}-${idx}`} className="notion-import__prop-pill">
              {p.name}: <em>{p.type}</em>
            </span>
          ))}
        </div>
      ) : null}
      {node.children.length > 0 ? (
        <ul className="notion-import__tree">
          {node.children.map((child, idx) => (
            <NodeItem key={`${child.title}-${idx}`} node={child} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function ImportPreviewTree({ preview }: { preview: ImportPreviewResponse }): ReactElement {
  return (
    <div className="notion-import__preview">
      <div className="notion-import__summary">
        <span>{preview.pageCount} page{preview.pageCount === 1 ? "" : "s"}</span>
        <span>{preview.databaseCount} database{preview.databaseCount === 1 ? "" : "s"}</span>
        <span>{preview.assetCount} asset{preview.assetCount === 1 ? "" : "s"}</span>
      </div>
      <ul className="notion-import__tree">
        <NodeItem node={preview.root} />
      </ul>
      {preview.warnings.length > 0 ? (
        <div className="notion-import__warnings" role="status">
          <strong>Notes &amp; warnings</strong>
          <ul>
            {preview.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
