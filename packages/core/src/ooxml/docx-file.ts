import { readFile } from "node:fs/promises";
import JSZip from "jszip";
import { replaceFile } from "../fs/replace-file.js";
import { openOfficeZip } from "./safe-zip.js";
import { assertWellFormed } from "./xml.js";

// Local components, not UTC. JSZip stores the DOS timestamp from local fields, and the worker's zone is not Node's.
const ZIP_DATE = new Date(2026, 0, 15, 0, 0, 0);

export class DocxFile {
  private constructor(
    private readonly zip: JSZip,
    private readonly changed = new Map<string, string>(),
    private readonly textCache = new Map<string, string>(),
  ) {}

  static async open(path: string): Promise<DocxFile> {
    const buf = new Uint8Array(await readFile(path));
    return DocxFile.fromBuffer(buf);
  }

  static async fromBuffer(buf: Uint8Array): Promise<DocxFile> {
    const zip = await openOfficeZip(buf);
    return new DocxFile(zip);
  }

  static create(): DocxFile {
    return new DocxFile(new JSZip());
  }

  /**
   * Copy stored parts without deflating and parsing the package again.
   * Merge used to round-trip `toBuffer`/`fromBuffer` for every call.
   */
  async clone(): Promise<DocxFile> {
    const copy = new JSZip();
    const pending: Array<Promise<void>> = [];
    this.zip.forEach((relativePath, file) => {
      if (file.dir) return;
      pending.push(
        file.async("uint8array").then((data) => {
          copy.file(relativePath, data, { date: ZIP_DATE, compression: "STORE", createFolders: false });
        }),
      );
    });
    await Promise.all(pending);
    return new DocxFile(copy, new Map(this.changed), new Map(this.textCache));
  }

  async text(path: string): Promise<string | undefined> {
    const override = this.changed.get(path);
    if (override !== undefined) return override;
    const cached = this.textCache.get(path);
    if (cached !== undefined) return cached;
    const file = this.zip.file(path);
    if (!file) return undefined;
    const xml = await file.async("string");
    this.textCache.set(path, xml);
    return xml;
  }

  setText(path: string, xml: string): void {
    this.changed.set(path, xml);
  }

  setBytes(path: string, data: Uint8Array): void {
    this.zip.file(path, data, { date: ZIP_DATE, compression: "DEFLATE", createFolders: false });
  }

  async xmlParts(): Promise<Array<{ path: string; xml: string }>> {
    const names = new Set<string>(this.changed.keys());
    this.zip.forEach((relativePath, file) => {
      if (file.dir) return;
      if (relativePath.endsWith(".xml") || relativePath.endsWith(".rels")) names.add(relativePath);
    });
    const parts: Array<{ path: string; xml: string }> = [];
    for (const path of [...names].sort()) {
      const xml = await this.text(path);
      if (xml !== undefined) parts.push({ path, xml });
    }
    return parts;
  }

  async assertWellFormed(): Promise<void> {
    for (const part of await this.xmlParts()) assertWellFormed(part.xml, part.path);
  }

  async toBuffer(): Promise<Uint8Array> {
    for (const [path, xml] of this.changed) {
      this.zip.file(path, xml, { date: ZIP_DATE, compression: "DEFLATE", createFolders: false });
    }
    return this.zip.generateAsync({
      type: "uint8array",
      compression: "DEFLATE",
      compressionOptions: { level: 6 },
    });
  }

  async write(path: string): Promise<void> {
    await replaceFile(path, await this.toBuffer());
  }
}
