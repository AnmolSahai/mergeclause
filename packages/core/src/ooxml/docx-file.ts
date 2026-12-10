import { readFile, writeFile } from "node:fs/promises";
import JSZip from "jszip";
import { assertWellFormed } from "./xml.js";

const ZIP_DATE = new Date("2026-01-15T00:00:00Z");

export class DocxFile {
  private constructor(
    private readonly zip: JSZip,
    private readonly changed = new Map<string, string>(),
  ) {}

  static async open(path: string): Promise<DocxFile> {
    const buf = new Uint8Array(await readFile(path));
    return DocxFile.fromBuffer(buf);
  }

  static async fromBuffer(buf: Uint8Array): Promise<DocxFile> {
    const zip = await JSZip.loadAsync(buf);
    return new DocxFile(zip);
  }

  static create(): DocxFile {
    return new DocxFile(new JSZip());
  }

  async text(path: string): Promise<string | undefined> {
    const override = this.changed.get(path);
    if (override !== undefined) return override;
    const file = this.zip.file(path);
    if (!file) return undefined;
    return file.async("string");
  }

  setText(path: string, xml: string): void {
    this.changed.set(path, xml);
  }

  setBytes(path: string, data: Uint8Array): void {
    this.zip.file(path, data, { date: ZIP_DATE, compression: "DEFLATE" });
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
      this.zip.file(path, xml, { date: ZIP_DATE, compression: "DEFLATE" });
    }
    return this.zip.generateAsync({
      type: "uint8array",
      compression: "DEFLATE",
      compressionOptions: { level: 6 },
    });
  }

  async write(path: string): Promise<void> {
    await writeFile(path, await this.toBuffer());
  }
}
