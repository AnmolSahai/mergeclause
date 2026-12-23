import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { buildDocx, lintDocument, MergeclauseError, parseDocxBuffer, parsePlaybook } from "mergeclause-core";

describe("parsePlaybook", () => {
  it("reads a playbook from yaml text", async () => {
    const raw = await readFile(new URL("../../../torture-tests/playbook.yaml", import.meta.url), "utf8");
    const playbook = parsePlaybook(raw);
    expect(playbook.version).toBe(1);
    expect(playbook.numeric_caps[0]?.id).toBe("liability-months");
    expect(playbook.numeric_caps[0]?.max).toBe(12);
    expect(playbook.locked_clauses[0]?.must_contain).toBe("State of Delaware");
  });

  it("parses a playbook saved with CRLF line endings", () => {
    const raw = "version: 1\r\nlocked_clauses: []\r\nnumeric_caps: []\r\nundefined_capitalized_terms: false\r\ndangling_cross_references: false\r\n";
    expect(parsePlaybook(raw).version).toBe(1);
  });

  it("rejects a playbook that is not version 1", () => {
    expect(() => parsePlaybook("version: 2\n")).toThrow(MergeclauseError);
    expect(() => parsePlaybook("version: 2\n")).toThrow(/version/);
  });
});

describe("numeric caps", () => {
  async function check(text: string, rule: string) {
    const doc = await parseDocxBuffer(await buildDocx({ paragraphs: [{ paraId: "00000001", text }] }));
    const playbook = parsePlaybook(`version: 1\nnumeric_caps:\n  - id: limit\n    match: Liability\n    ${rule}`);
    return lintDocument(doc.ast, playbook);
  }

  it("checks grouped currency amounts as one value, including cents", async () => {
    expect(await check("1. Liability cap is $10,000.", "max: 10000")).toEqual([]);
    expect(await check("1. Liability cap is $100,000.50.", "max: 10000")).toMatchObject([
      { ruleId: "limit", message: "100000.5 exceeds cap 10000" },
    ]);
  });

  it("excludes clause labels from the amount before a unit", async () => {
    const rule = "max: 12\n    unit: months";
    expect(await check("23. Liability. Provider shall cover 6 months of costs.", rule)).toEqual([]);
    expect(await check("23. Liability. Provider shall cover 18 months of costs.", rule)).toMatchObject([
      { path: "23", message: "18 months exceeds cap 12" },
    ]);
  });
});
