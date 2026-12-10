import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { generateAll } from "../../../torture-tests/generate.ts";
import { main, type Io } from "../src/index.js";

let root = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "mergeclause-cli-"));
  await generateAll(root);
});

describe("cli", () => {
  it("prints semantic diff json and returns the policy and conflict exit codes", async () => {
    const diff = capture();
    const diffCode = await main(
      ["diff", join(root, "02-sneaky-pdf-return/msa.docx"), join(root, "02-sneaky-pdf-return/return.pdf"), "--semantic", "--json"],
      diff.io,
    );
    expect(diffCode).toBe(0);
    const parsed = JSON.parse(diff.out) as { changes: Array<{ tags: string[] }> };
    expect(parsed.changes.some((change) => change.tags.includes("NEGATION_FLIP"))).toBe(true);

    const bad = capture();
    const badCode = await main(["check", "--rules", fileURLToPath(new URL("../../../torture-tests/playbook.yaml", import.meta.url)), join(root, "08-playbook/violations.docx")], bad.io);
    expect(badCode).toBe(1);
    expect(bad.out).toContain("liability-months");

    const good = capture();
    const goodCode = await main(["check", "--rules", fileURLToPath(new URL("../../../torture-tests/playbook.yaml", import.meta.url)), join(root, "08-playbook/clean.docx")], good.io);
    expect(goodCode).toBe(0);

    const outDir = await mkdtemp(join(tmpdir(), "mergeclause-cli-out-"));
    const merge = capture();
    const mergeCode = await main(
      [
        "merge",
        "--base",
        join(root, "07-overlap-conflict/base.docx"),
        "--left",
        join(root, "07-overlap-conflict/left.docx"),
        "--right",
        join(root, "07-overlap-conflict/right.docx"),
        "--out",
        join(outDir, "merged.docx"),
        "--conflicts",
        join(outDir, "conflicts.json"),
        "--left-author",
        "Left Counsel",
        "--right-author",
        "Right Counsel",
      ],
      merge.io,
    );
    expect(mergeCode).toBe(2);
    expect(merge.out).toContain("1 conflict");
    expect(merge.out).toContain("Conflict 1: 2. Liability (path 2)");
    const conflicts = JSON.parse(await readFile(join(outDir, "conflicts.json"), "utf8")) as {
      conflicts: Array<{ path: string; label: string }>;
    };
    expect(conflicts.conflicts[0]).toMatchObject({ path: "2", label: "2. Liability" });

    const resolved = capture();
    const resolvedCode = await main(
      [
        "merge",
        "--base",
        join(root, "07-overlap-conflict/base.docx"),
        "--left",
        join(root, "07-overlap-conflict/left.docx"),
        "--right",
        join(root, "07-overlap-conflict/right.docx"),
        "--out",
        join(outDir, "resolved.docx"),
        "--conflicts",
        join(outDir, "resolved-conflicts.json"),
        "--resolution",
        "1=left",
        "--left-author",
        "Left Counsel",
        "--right-author",
        "Right Counsel",
      ],
      resolved.io,
    );
    expect(resolvedCode).toBe(0);
    expect(resolved.out).toContain("0 conflict");
    const text = capture();
    const textCode = await main(["text", "--accepted", join(outDir, "resolved.docx")], text.io);
    expect(textCode).toBe(0);
    expect(text.out).toContain("eighteen (18)");

    const unknown = capture();
    const unknownCode = await main(
      [
        "merge",
        "--base",
        join(root, "07-overlap-conflict/base.docx"),
        "--left",
        join(root, "07-overlap-conflict/left.docx"),
        "--right",
        join(root, "07-overlap-conflict/right.docx"),
        "--out",
        join(outDir, "unknown.docx"),
        "--conflicts",
        join(outDir, "unknown-conflicts.json"),
        "--resolution",
        "9=right",
      ],
      unknown.io,
    );
    expect(unknownCode).toBe(3);
    expect(unknown.err).toContain("valid ids: 1");
  });
});

function capture(): { io: Io; out: string; err: string } {
  const state = { out: "", err: "" };
  return {
    ...state,
    io: {
      stdout: (chunk) => {
        state.out += chunk;
      },
      stderr: (chunk) => {
        state.err += chunk;
      },
    },
    get out() {
      return state.out;
    },
    get err() {
      return state.err;
    },
  };
}
