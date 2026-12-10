import { describe, expect, it } from "vitest";
import { collectRevisionIds, planRevisionIds, stampRevisionIds } from "../src/ooxml/revision-ids.js";

describe("revision id plan", () => {
  it("keeps frozen ids and fills the gap before the next frozen id", () => {
    const plan = planRevisionIds([
      { kind: "frozen", id: 1 },
      { kind: "new" },
      { kind: "frozen", id: 3 },
    ]);
    expect(plan.ids).toEqual([1, 2, 3]);
    expect(plan.monotonic).toBe(true);
  });

  it("does not rewrite a frozen paragraph and collects the ids it stamps", () => {
    const frozen = `<w:p><w:del w:id="5" w:author="Ann">x</w:del></w:p>`;
    const fresh = `<w:p><w:ins w:id="__REV__" w:author="Bo">y</w:ins></w:p>`;
    const stamped = stampRevisionIds([
      { xml: frozen, frozen: true },
      { xml: fresh, frozen: false },
    ]);
    expect(stamped.xmls[0]).toBe(frozen);
    expect(stamped.xmls[1]).toContain('w:id="6"');
    expect(collectRevisionIds(`${stamped.xmls[0]}${stamped.xmls[1]}`)).toEqual([5, 6]);
  });
});
