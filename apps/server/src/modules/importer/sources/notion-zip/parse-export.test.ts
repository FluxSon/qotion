import { describe, expect, it } from "vitest";
import { parseCsvDatabase } from "./csv.ts";
import { parsedExportToTemplateSpec, parseNotionZipEntries } from "./parse-export.ts";

const PNG_1PX = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082", "hex");

describe("parseCsvDatabase", () => {
  it("infers title, select, multi_select, date, checkbox, url, number, and relation columns", () => {
    const csv = [
      "Name,Status,Tags,Due,Done,Docs,Hours,Project",
      'Write spec,In Progress,"docs, backend",2027-01-15,Yes,https://example.com/spec,4,"Qotion (https://www.notion.so/1234567890abcdef1234567890abcdef)"',
      'Ship UI,Done,"frontend, design",2027-01-20,No,https://example.com/ui,8,"Qotion (1234567890abcdef1234567890abcdef)"',
      'Review PR,In Progress,"backend",2027-01-25,Yes,https://example.com/pr,2,"Core (abcdef1234567890abcdef1234567890)"',
    ].join("\n");

    const parsed = parseCsvDatabase("Tasks", csv);
    expect(parsed.columns.map((c) => c.type)).toEqual([
      "title",
      "select",
      "multi_select",
      "date",
      "checkbox",
      "url",
      "number",
      "relation",
    ]);
    expect(parsed.rows).toHaveLength(3);
    expect(parsed.warnings.some((w) => w.includes("relation"))).toBe(true);
  });
});

describe("parseNotionZipEntries", () => {
  it("reconstructs nested pages, embedded assets, CSV databases, and converts to TemplateSpec", () => {
    const rootId = "11111111111111111111111111111111";
    const subId = "22222222222222222222222222222222";
    const dbId = "33333333333333333333333333333333";

    const entries = [
      {
        path: `Project Hub ${rootId}.md`,
        data: Buffer.from(
          [
            "# Project Hub",
            "",
            "- [x] Set up repo",
            "- [ ] Ship template importer",
            "",
            "> Keep it simple.",
            "",
            "![Diagram](diagram.png)",
          ].join("\n"),
        ),
      },
      {
        path: "diagram.png",
        data: PNG_1PX,
      },
      {
        path: `Project Hub ${rootId}/Roadmap ${subId}.md`,
        data: Buffer.from("## Q1\n\n- Milestone A\n- Milestone B"),
      },
      {
        path: `Project Hub ${rootId}/Tasks ${dbId}.csv`,
        data: Buffer.from("Task,Status,Done\nAlpha,Doing,No\nBeta,Done,Yes\n"),
      },
    ];

    const parsed = parseNotionZipEntries(entries, "staging123456");
    expect(parsed.title).toBe("Project Hub");
    expect(parsed.preview.stagingId).toBe("staging123456");
    expect(parsed.preview.pageCount).toBe(2);
    expect(parsed.preview.databaseCount).toBe(1);
    expect(parsed.preview.assetCount).toBe(1);
    expect(parsed.root.children[0]?.title).toBe("Roadmap");
    expect(parsed.root.databases[0]?.title).toBe("Tasks");

    const spec = parsedExportToTemplateSpec(parsed, { id: "wt-test-hub" });
    expect(spec.category).toBe("Custom");
    expect(spec.page.title).toBe("Project Hub");
    expect(spec.page.children?.[0]?.title).toBe("Roadmap");
    expect(spec.page.databases?.[0]?.title).toBe("Tasks");
    expect(spec.page.databases?.[0]?.rows).toHaveLength(2);
  });
});
