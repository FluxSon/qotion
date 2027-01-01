import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { readSafeZip, sanitizeEntryPath } from "./zip-reader.ts";

/** Builds a minimal valid ZIP archive with stored (method=0) or deflate (method=8) entries for testing. */
function makeZip(entries: Array<{ name: string; content: Buffer; method?: 0 | 8; externalAttrs?: number; forceUncompressed?: number }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const method = e.method ?? 0;
    const data = method === 8 ? deflateRawSync(e.content) : e.content;
    const uncompressedSize = e.forceUncompressed ?? e.content.length;

    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(data.length, 18);
    lfh.writeUInt32LE(uncompressedSize, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(lfh, 30);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(uncompressedSize, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(e.externalAttrs ?? 0, 38);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);

    localParts.push(lfh, data);
    cdParts.push(cd);
    offset += lfh.length + data.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

describe("readSafeZip", () => {
  it("extracts stored and deflated entries while skipping __MACOSX and .DS_Store", () => {
    const zip = makeZip([
      { name: "Home 1234567890abcdef1234567890abcdef.md", content: Buffer.from("# Hello"), method: 8 },
      { name: "notes.csv", content: Buffer.from("Name,Done\nTask,Yes"), method: 0 },
      { name: "__MACOSX/._Home.md", content: Buffer.from("meta") },
      { name: "sub/.DS_Store", content: Buffer.from("junk") },
    ]);
    const extracted = readSafeZip(zip);
    expect(extracted.map((e) => e.path)).toEqual(["Home 1234567890abcdef1234567890abcdef.md", "notes.csv"]);
    expect(extracted[0]?.data.toString("utf8")).toBe("# Hello");
    expect(extracted[1]?.data.toString("utf8")).toBe("Name,Done\nTask,Yes");
  });

  it("rejects zip-slip path traversal, absolute paths, drive letters, and backslashes", () => {
    expect(() => sanitizeEntryPath("../evil.txt")).toThrow(/traversal/i);
    expect(() => sanitizeEntryPath("a/../../evil.txt")).toThrow(/traversal/i);
    expect(() => sanitizeEntryPath("/etc/passwd")).toThrow(/absolute/i);
    expect(() => sanitizeEntryPath("C:/Windows/System32/evil.dll")).toThrow(/absolute/i);
    expect(() => sanitizeEntryPath("folder\\evil.txt")).toThrow(/traversal/i);

    const evil = makeZip([{ name: "../escape.md", content: Buffer.from("pwn") }]);
    expect(() => readSafeZip(evil)).toThrow(/traversal/i);
  });

  it("rejects symlinks inside the archive", () => {
    const symlinkZip = makeZip([
      { name: "link.md", content: Buffer.from("/etc/passwd"), externalAttrs: (0o120777 << 16) >>> 0 },
    ]);
    expect(() => readSafeZip(symlinkZip)).toThrow(/symlink/i);
  });

  it("rejects zip-bomb compression ratios", () => {
    const zeros = Buffer.alloc(1024 * 1024, 0);
    const bomb = makeZip([{ name: "bomb.txt", content: zeros, method: 8 }]);
    expect(() => readSafeZip(bomb)).toThrow(/ratio|limit/i);
  });

  it("rejects stored entries with mismatched compressed vs uncompressed sizes", () => {
    const spoofed = makeZip([{ name: "spoof.txt", content: Buffer.from("hello world"), method: 0, forceUncompressed: 0 }]);
    expect(() => readSafeZip(spoofed)).toThrow(/mismatch/i);
  });

  it("normalizes dot segments in paths", () => {
    expect(sanitizeEntryPath("./Folder/./Page.md")).toBe("Folder/Page.md");
  });
});
