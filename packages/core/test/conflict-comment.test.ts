import { describe, expect, it } from "vitest";
import { clauseConflictLabel, conflictText } from "../src/merge/three-way.js";

describe("conflict comment text", () => {
  it("does not add a second period when the clause already ends with one", () => {
    expect(
      conflictText({
        id: "1",
        label: "5",
        leftAuthor: "Tax Counsel",
        rightAuthor: "Privacy Counsel",
        leftText: "5. Liability. Liability shall not exceed eighteen (18) months of fees.",
        rightText: "5. Liability. Liability shall not exceed six (6) months of fees.",
      }),
    ).toBe(
      "Conflict 1: both sides edited 5. Tax Counsel proposed: 5. Liability. Liability shall not exceed eighteen (18) months of fees. Privacy Counsel proposed: 5. Liability. Liability shall not exceed six (6) months of fees.",
    );
  });

  it("keeps other terminal punctuation and still closes a bare proposal", () => {
    expect(
      conflictText({
        id: "2",
        label: "4",
        leftAuthor: "Tax Counsel",
        rightAuthor: "Privacy Counsel",
        leftText: "Shall the cap apply?",
        rightText: "No",
      }),
    ).toBe("Conflict 2: both sides edited 4. Tax Counsel proposed: Shall the cap apply? Privacy Counsel proposed: No.");
    expect(
      conflictText({
        id: "3",
        label: "1",
        leftAuthor: "Left",
        rightAuthor: "Right",
        leftText: "",
        rightText: "Keep it!",
      }),
    ).toBe("Conflict 3: both sides edited 1. Left proposed: (deletion). Right proposed: Keep it!");
    expect(
      conflictText({
        id: "4",
        label: "2",
        leftAuthor: "Left",
        rightAuthor: "Right",
        leftText: 'See "Exhibit A."',
        rightText: "See the schedule...",
      }),
    ).toBe('Conflict 4: both sides edited 2. Left proposed: See "Exhibit A." Right proposed: See the schedule...');
  });
});

describe("conflict labels", () => {
  it("uses the clause number and heading when the paragraph has both", () => {
    expect(
      clauseConflictLabel({
        text: "3. Limitation of Liability. The cap is twelve months of fees.",
        body: "Limitation of Liability. The cap is twelve months of fees.",
        prefixRaw: "3. ",
        numbering: { label: "3", tokens: [{ kind: "decimal", raw: "3" }], inherited: false },
      }),
    ).toBe("3. Limitation of Liability");
  });

  it("quotes the base text when the paragraph has no heading or number", () => {
    const text =
      'Customer may access the Cloud Service for a limited [fill in length of pilot/trial, e.g. 3 months] trial ("Pilot Period"). The Subscription Period will automatically start following the Pilot Period.';
    expect(clauseConflictLabel({ text, body: text, prefixRaw: "" })).toBe(
      '"Customer may access the Cloud Service for a limited [fill in…"',
    );
  });
});
