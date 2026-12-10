import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { MergeclauseError, parsePlaybook } from "mergeclause-core";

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
