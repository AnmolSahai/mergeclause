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

  it("rejects a playbook that is not version 1", () => {
    expect(() => parsePlaybook("version: 2\n")).toThrow(MergeclauseError);
    expect(() => parsePlaybook("version: 2\n")).toThrow(/version/);
  });
});
