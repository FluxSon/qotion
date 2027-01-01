import { inflateRawSync } from "node:zlib";
import {
  IMPORT_ZIP_MAX_BYTES,
  IMPORT_ZIP_MAX_ENTRIES,
  IMPORT_ZIP_MAX_RATIO,
  IMPORT_ZIP_MAX_UNCOMPRESSED_BYTES,
} from "@tn/core/contracts";
import { AppError } from "../../../../errors.ts";

export interface ZipEntry {
  path: string;
  data: Buffer;
}

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const SYMLINK_MODE = 0o120000;
const ZIP64_16 = 0xffff;
const ZIP64_32 = 0xffffffff;

export function sanitizeEntryPath(raw: string): string {
  if (raw.includes("\0")) throw new AppError("VALIDATION_FAILED", "Archive contains an invalid path");
  if (raw.includes("\\")) throw new AppError("VALIDATION_FAILED", "Archive path traversal is not allowed");
  const normalized = raw.replace(/\/+/g, "/");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
    throw new AppError("VALIDATION_FAILED", "Archive contains an absolute path");
  }
  const segments = normalized.split("/").filter((s) => s.length > 0 && s !== ".");
  if (segments.some((s) => s === "..")) {
    throw new AppError("VALIDATION_FAILED", "Archive path traversal is not allowed");
  }
  return segments.join("/");
}

function shouldSkip(entryPath: string): boolean {
  if (!entryPath) return true;
  return entryPath.split("/").some((p) => p === "__MACOSX" || p === ".DS_Store");
}

function findEocdOffset(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 65_557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) !== EOCD_SIG) continue;
    const commentLen = buf.readUInt16LE(i + 20);
    if (i + 22 + commentLen === buf.length) return i;
  }
  throw new AppError("VALIDATION_FAILED", "File is not a valid ZIP archive");
}

function checkBounds(buf: Buffer, offset: number, length: number): void {
  if (offset < 0 || length < 0 || offset + length > buf.length) {
    throw new AppError("VALIDATION_FAILED", "ZIP archive is truncated or corrupted");
  }
}

function readEntryData(
  buf: Buffer,
  opts: { localHeaderOffset: number; method: number; compressedSize: number; uncompressedSize: number; remainingBudget: number },
): Buffer {
  checkBounds(buf, opts.localHeaderOffset, 30);
  if (buf.readUInt32LE(opts.localHeaderOffset) !== LFH_SIG) {
    throw new AppError("VALIDATION_FAILED", "ZIP local file header is invalid");
  }
  const nameLen = buf.readUInt16LE(opts.localHeaderOffset + 26);
  const extraLen = buf.readUInt16LE(opts.localHeaderOffset + 28);
  const dataOffset = opts.localHeaderOffset + 30 + nameLen + extraLen;
  checkBounds(buf, dataOffset, opts.compressedSize);
  const slice = buf.subarray(dataOffset, dataOffset + opts.compressedSize);
  if (opts.method === 0) {
    if (opts.compressedSize !== opts.uncompressedSize) {
      throw new AppError("VALIDATION_FAILED", "Stored ZIP entry size mismatch");
    }
    return Buffer.from(slice);
  }
  if (opts.method === 8) {
    const maxOutputLength = Math.min(opts.uncompressedSize, opts.remainingBudget);
    const out = inflateRawSync(slice, { maxOutputLength });
    if (out.length !== opts.uncompressedSize) throw new AppError("VALIDATION_FAILED", "ZIP entry size mismatch");
    return out;
  }
  throw new AppError("VALIDATION_FAILED", `Unsupported ZIP compression method (${opts.method})`);
}

function checkRatio(compressedSize: number, uncompressedSize: number): void {
  if (compressedSize === 0 && uncompressedSize > 0) {
    throw new AppError("PAYLOAD_TOO_LARGE", "ZIP archive rejected due to suspicious compression ratio");
  }
  if (compressedSize > 0 && uncompressedSize / compressedSize > IMPORT_ZIP_MAX_RATIO) {
    throw new AppError("PAYLOAD_TOO_LARGE", "ZIP archive rejected due to suspicious compression ratio");
  }
}

function parseCdEntry(buf: Buffer, cdOffset: number) {
  checkBounds(buf, cdOffset, 46);
  if (buf.readUInt32LE(cdOffset) !== CD_SIG) throw new AppError("VALIDATION_FAILED", "ZIP central directory is invalid");
  const flags = buf.readUInt16LE(cdOffset + 8);
  if ((flags & 1) !== 0) throw new AppError("VALIDATION_FAILED", "Encrypted ZIP archives are not supported");
  const method = buf.readUInt16LE(cdOffset + 10);
  const compressedSize = buf.readUInt32LE(cdOffset + 20);
  const uncompressedSize = buf.readUInt32LE(cdOffset + 24);
  const nameLen = buf.readUInt16LE(cdOffset + 28);
  const extraLen = buf.readUInt16LE(cdOffset + 30);
  const commentLen = buf.readUInt16LE(cdOffset + 32);
  const externalAttrs = buf.readUInt32LE(cdOffset + 38);
  const localHeaderOffset = buf.readUInt32LE(cdOffset + 42);
  if (compressedSize === ZIP64_32 || uncompressedSize === ZIP64_32 || localHeaderOffset === ZIP64_32) {
    throw new AppError("PAYLOAD_TOO_LARGE", "ZIP64 archives are not supported");
  }
  checkBounds(buf, cdOffset + 46, nameLen);
  const rawName = buf.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString("utf8");
  return { method, compressedSize, uncompressedSize, externalAttrs, localHeaderOffset, rawName, nextOffset: cdOffset + 46 + nameLen + extraLen + commentLen };
}

/**
 * Safely reads a Notion export ZIP archive into memory with strict guards against
 * zip-slip path traversal, symlinks, ZIP64 sentinels, overlapping stored entries, zip bombs, and macOS metadata noise.
 */
export function readSafeZip(buf: Buffer): ZipEntry[] {
  if (buf.length > IMPORT_ZIP_MAX_BYTES) throw new AppError("PAYLOAD_TOO_LARGE", "ZIP archive exceeds the 50 MB limit");
  const eocdOffset = findEocdOffset(buf);
  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  let cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (entryCount === ZIP64_16 || cdOffset === ZIP64_32) throw new AppError("PAYLOAD_TOO_LARGE", "ZIP64 archives are not supported");
  if (entryCount > IMPORT_ZIP_MAX_ENTRIES) throw new AppError("PAYLOAD_TOO_LARGE", `ZIP archive exceeds the ${IMPORT_ZIP_MAX_ENTRIES} file limit`);
  if (cdOffset > eocdOffset) throw new AppError("VALIDATION_FAILED", "ZIP central directory offset is invalid");

  const entries: ZipEntry[] = [];
  let totalUncompressed = 0;

  for (let i = 0; i < entryCount; i++) {
    const cd = parseCdEntry(buf, cdOffset);
    cdOffset = cd.nextOffset;
    if (((cd.externalAttrs >>> 16) & 0o170000) === SYMLINK_MODE) throw new AppError("VALIDATION_FAILED", "ZIP archive symlinks are not allowed");
    if (cd.rawName.endsWith("/")) continue;
    const entryPath = sanitizeEntryPath(cd.rawName);
    if (shouldSkip(entryPath)) continue;

    const remainingBudget = IMPORT_ZIP_MAX_UNCOMPRESSED_BYTES - totalUncompressed;
    if (cd.uncompressedSize > remainingBudget) throw new AppError("PAYLOAD_TOO_LARGE", "ZIP archive uncompressed size exceeds the 150 MB limit");
    checkRatio(cd.compressedSize, cd.uncompressedSize);
    const data = readEntryData(buf, { localHeaderOffset: cd.localHeaderOffset, method: cd.method, compressedSize: cd.compressedSize, uncompressedSize: cd.uncompressedSize, remainingBudget });
    totalUncompressed += data.length;
    entries.push({ path: entryPath, data });
  }
  return entries;
}
