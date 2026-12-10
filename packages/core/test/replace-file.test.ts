import { mkdtemp, open, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { replaceFile } from "../src/fs/replace-file.ts";

describe("replaceFile", () => {
  it("creates a file and replaces it, including in a directory whose name has a space", async () => {
    const root = await mkdtemp(join(tmpdir(), "mergeclause replace "));
    const path = join(root, "nested", "merged.docx");
    await replaceFile(path, "one");
    await replaceFile(path, "two");
    expect(await readFile(path, "utf8")).toBe("two");

    const handle = await open(path, "r");
    try {
      await replaceFile(path, Uint8Array.from([3, 4, 5]));
    } finally {
      await handle.close();
    }
    expect(Array.from(await readFile(path))).toEqual([3, 4, 5]);
  });
});