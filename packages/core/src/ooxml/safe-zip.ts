import JSZip from "jszip";
import { MergeclauseError } from "../errors.js";
import { PACKAGE_LIMITS } from "./limits.js";

// Local components, not UTC. JSZip stores the DOS timestamp from local fields, and the worker's zone is not Node's.
const ZIP_DATE = new Date(2026, 0, 15, 0, 0, 0);
const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const ZIP64 = 0xffffffff;
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

interface ZipEntry {
  name: string;
  method: number;
  flags: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

export async function openOfficeZip(buf: Uint8Array): Promise<JSZip> {
  assertHeader(buf);
  const entries = listEntries(buf);
  const files = new Map<string, Uint8Array>();
  let total = 0;
  for (const entry of entries) {
    const data = await readEntry(buf, entry);
    total += data.byteLength;
    if (total > PACKAGE_LIMITS.maxUncompressedBytes) {
      throw new MergeclauseError("docx uncompressed size exceeds the limit", 3, "invalid");
    }
    if (files.has(entry.name)) throw new MergeclauseError(`docx has a duplicate entry ${entry.name}`, 3, "invalid");
    files.set(entry.name, data);
  }
  assertKind(files);
  const zip = new JSZip();
  for (const [name, data] of files) {
    zip.file(name, data, { date: ZIP_DATE, compression: "STORE", createFolders: false });
  }
  return zip;
}

export function assertNoDtd(xml: string, label: string): void {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) {
    throw new MergeclauseError(`${label} contains a DTD or entity declaration`, 3, "invalid");
  }
}

function assertHeader(buf: Uint8Array): void {
  if (buf.byteLength === 0) throw new MergeclauseError("docx is empty", 3, "invalid");
  if (buf.byteLength > PACKAGE_LIMITS.maxPackageBytes) {
    throw new MergeclauseError(`docx exceeds ${PACKAGE_LIMITS.maxPackageBytes} bytes`, 3, "invalid");
  }
  if (startsWith(buf, OLE)) {
    throw new MergeclauseError("password-protected or legacy .doc package is not a .docx", 3, "invalid");
  }
  if (startsWith(buf, [0x25, 0x50, 0x44, 0x46])) {
    throw new MergeclauseError("file is a PDF, not a .docx", 3, "invalid");
  }
  if (!(buf[0] === 0x50 && buf[1] === 0x4b)) {
    throw new MergeclauseError("file is not a .docx package", 3, "invalid");
  }
}

function assertKind(files: ReadonlyMap<string, Uint8Array>): void {
  for (const name of files.keys()) {
    if (name === "EncryptionInfo" || name === "EncryptedPackage") {
      throw new MergeclauseError("password-protected docx cannot be read", 3, "invalid");
    }
    if (name === "word/vbaProject.bin" || name.endsWith("/vbaProject.bin")) {
      throw new MergeclauseError("macro-enabled .docm package is not accepted as .docx", 3, "invalid");
    }
  }
  const types = files.get("[Content_Types].xml");
  const document = files.get("word/document.xml");
  if (!types) throw new MergeclauseError("docx is missing [Content_Types].xml", 3, "invalid");
  if (!document) throw new MergeclauseError("docx is missing word/document.xml", 3, "invalid");
  const typeText = utf8(types);
  assertNoDtd(typeText, "[Content_Types].xml");
  if (/macroEnabled/i.test(typeText)) {
    throw new MergeclauseError("macro-enabled .docm package is not accepted as .docx", 3, "invalid");
  }
  if (/wordprocessingml\.template\.main\+xml/i.test(typeText)) {
    throw new MergeclauseError("Word template .dotx is not accepted as .docx", 3, "invalid");
  }
  for (const [name, data] of files) {
    if (!name.endsWith(".xml") && !name.endsWith(".rels")) continue;
    assertNoDtd(utf8(data), name);
  }
}

function listEntries(buf: Uint8Array): ZipEntry[] {
  const eocd = findEocd(buf);
  if (eocd < 0) throw new MergeclauseError("docx zip directory is missing or corrupt", 3, "invalid");
  let entryCount = readU16(buf, eocd + 10);
  let centralSize = readU32(buf, eocd + 12);
  let centralOffset = readU32(buf, eocd + 16);
  if (entryCount === 0xffff || centralSize === ZIP64 || centralOffset === ZIP64) {
    const zip64 = readZip64(buf, eocd);
    entryCount = zip64.entryCount;
    centralSize = zip64.centralSize;
    centralOffset = zip64.centralOffset;
  }
  if (entryCount > PACKAGE_LIMITS.maxZipEntries) {
    throw new MergeclauseError(`docx has ${entryCount} entries; limit is ${PACKAGE_LIMITS.maxZipEntries}`, 3, "invalid");
  }
  if (centralOffset > buf.length || centralSize > buf.length - centralOffset) {
    throw new MergeclauseError("docx zip directory is outside the file", 3, "invalid");
  }
  const entries: ZipEntry[] = [];
  let cursor = centralOffset;
  const end = centralOffset + centralSize;
  while (cursor + 46 <= end && entries.length < entryCount) {
    if (readU32(buf, cursor) !== SIG_CENTRAL) throw new MergeclauseError("docx zip directory is corrupt", 3, "invalid");
    const flags = readU16(buf, cursor + 8);
    const method = readU16(buf, cursor + 10);
    let compressedSize = readU32(buf, cursor + 20);
    let uncompressedSize = readU32(buf, cursor + 24);
    const nameLength = readU16(buf, cursor + 28);
    const extraLength = readU16(buf, cursor + 30);
    const commentLength = readU16(buf, cursor + 32);
    let localOffset = readU32(buf, cursor + 42);
    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLength;
    const extraEnd = nameEnd + extraLength;
    if (extraEnd + commentLength > end) throw new MergeclauseError("docx zip directory is corrupt", 3, "invalid");
    if (compressedSize === ZIP64 || uncompressedSize === ZIP64 || localOffset === ZIP64) {
      const extra = readZip64Extra(buf.subarray(nameEnd, extraEnd), compressedSize, uncompressedSize, localOffset);
      compressedSize = extra.compressedSize;
      uncompressedSize = extra.uncompressedSize;
      localOffset = extra.localOffset;
    }
    const name = utf8(buf.subarray(nameStart, nameEnd));
    cursor = extraEnd + commentLength;
    if (name.endsWith("/")) continue;
    assertSafeName(name);
    if ((flags & 0x1) !== 0) throw new MergeclauseError("password-protected docx cannot be read", 3, "invalid");
    if (method !== 0 && method !== 8) throw new MergeclauseError(`docx entry ${name} uses an unsupported compression method`, 3, "invalid");
    assertSizes(name, compressedSize, uncompressedSize);
    entries.push({ name, method, flags, compressedSize, uncompressedSize, localOffset });
  }
  if (entries.length > PACKAGE_LIMITS.maxZipEntries) {
    throw new MergeclauseError(`docx has too many entries; limit is ${PACKAGE_LIMITS.maxZipEntries}`, 3, "invalid");
  }
  return entries;
}

function assertSizes(name: string, compressed: number, uncompressed: number): void {
  if (uncompressed > PACKAGE_LIMITS.maxEntryBytes || compressed > PACKAGE_LIMITS.maxPackageBytes) {
    throw new MergeclauseError(`docx entry ${name} exceeds the size limit`, 3, "invalid");
  }
  if (uncompressed > 1024 * 1024) {
    const ratio = compressed === 0 ? uncompressed : uncompressed / compressed;
    if (ratio > PACKAGE_LIMITS.maxCompressionRatio) {
      throw new MergeclauseError(`docx entry ${name} expands too far for its compressed size`, 3, "invalid");
    }
  }
}

function assertSafeName(name: string): void {
  if (name.length === 0 || name.includes("\0") || name.includes("\\") || name.startsWith("/") || name.split("/").includes("..")) {
    throw new MergeclauseError("docx entry name escapes the package", 3, "invalid");
  }
}

async function readEntry(buf: Uint8Array, entry: ZipEntry): Promise<Uint8Array> {
  if (entry.localOffset + 30 > buf.length || readU32(buf, entry.localOffset) !== SIG_LOCAL) {
    throw new MergeclauseError(`docx entry ${entry.name} is outside the file`, 3, "invalid");
  }
  const nameLength = readU16(buf, entry.localOffset + 26);
  const extraLength = readU16(buf, entry.localOffset + 28);
  const dataStart = entry.localOffset + 30 + nameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buf.length) throw new MergeclauseError(`docx entry ${entry.name} is truncated`, 3, "invalid");
  const compressed = buf.subarray(dataStart, dataEnd);
  if (entry.method === 0) {
    if (compressed.byteLength > PACKAGE_LIMITS.maxEntryBytes) {
      throw new MergeclauseError(`docx entry ${entry.name} exceeds the size limit`, 3, "invalid");
    }
    return compressed;
  }
  return inflateLimited(compressed, Math.min(entry.uncompressedSize || PACKAGE_LIMITS.maxEntryBytes, PACKAGE_LIMITS.maxEntryBytes), entry.name);
}

async function inflateLimited(compressed: Uint8Array, cap: number, name: string): Promise<Uint8Array> {
  try {
    const stream = new DecompressionStream("deflate-raw");
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();
    const write = writer
      .write(compressed)
      .then(() => writer.close())
      .catch(() => undefined);
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      const value = next.value;
      total += value.byteLength;
      if (total > cap) {
        await reader.cancel().catch(() => undefined);
        throw new MergeclauseError(`docx entry ${name} exceeds the size limit`, 3, "invalid");
      }
      chunks.push(value);
    }
    await write;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  } catch (error) {
    if (error instanceof MergeclauseError) throw error;
    throw new MergeclauseError(`docx entry ${name} could not be decompressed`, 3, "invalid");
  }
}

function readZip64(buf: Uint8Array, eocd: number): { entryCount: number; centralSize: number; centralOffset: number } {
  if (eocd < 20 || readU32(buf, eocd - 20) !== SIG_ZIP64_LOCATOR) {
    throw new MergeclauseError("docx zip64 directory is corrupt", 3, "invalid");
  }
  const offset = readU64(buf, eocd - 12);
  if (offset + 56 > buf.length || readU32(buf, offset) !== SIG_ZIP64_EOCD) {
    throw new MergeclauseError("docx zip64 directory is corrupt", 3, "invalid");
  }
  return {
    entryCount: readU64(buf, offset + 32),
    centralSize: readU64(buf, offset + 40),
    centralOffset: readU64(buf, offset + 48),
  };
}

function readZip64Extra(
  extra: Uint8Array,
  compressedSize: number,
  uncompressedSize: number,
  localOffset: number,
): { compressedSize: number; uncompressedSize: number; localOffset: number } {
  let cursor = 0;
  while (cursor + 4 <= extra.length) {
    const id = readU16(extra, cursor);
    const size = readU16(extra, cursor + 2);
    const start = cursor + 4;
    const end = start + size;
    if (end > extra.length) break;
    if (id === 0x0001) {
      let at = start;
      if (uncompressedSize === ZIP64 && at + 8 <= end) {
        uncompressedSize = readU64(extra, at);
        at += 8;
      }
      if (compressedSize === ZIP64 && at + 8 <= end) {
        compressedSize = readU64(extra, at);
        at += 8;
      }
      if (localOffset === ZIP64 && at + 8 <= end) localOffset = readU64(extra, at);
      return { compressedSize, uncompressedSize, localOffset };
    }
    cursor = end;
  }
  throw new MergeclauseError("docx zip64 extra field is missing", 3, "invalid");
}

function findEocd(buf: Uint8Array): number {
  const min = Math.max(0, buf.length - (65535 + 22));
  for (let index = buf.length - 22; index >= min; index -= 1) {
    if (readU32(buf, index) === SIG_EOCD) return index;
  }
  return -1;
}

function readU16(buf: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 2 > buf.length) throw new MergeclauseError("docx zip is truncated", 3, "invalid");
  return (buf[offset] ?? 0) | ((buf[offset + 1] ?? 0) << 8);
}

function readU32(buf: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 4 > buf.length) throw new MergeclauseError("docx zip is truncated", 3, "invalid");
  return (
    (buf[offset] ?? 0) |
    ((buf[offset + 1] ?? 0) << 8) |
    ((buf[offset + 2] ?? 0) << 16) |
    ((buf[offset + 3] ?? 0) << 24)
  ) >>> 0;
}

function readU64(buf: Uint8Array, offset: number): number {
  const low = readU32(buf, offset);
  const high = readU32(buf, offset + 4);
  if (high > 0x1fffff) throw new MergeclauseError("docx entry is larger than the supported limit", 3, "invalid");
  return high * 0x100000000 + low;
}

function utf8(buf: Uint8Array): string {
  return new TextDecoder().decode(buf);
}

function startsWith(buf: Uint8Array, magic: readonly number[]): boolean {
  if (buf.length < magic.length) return false;
  return magic.every((byte, index) => buf[index] === byte);
}
