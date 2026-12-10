import { describe, expect, it } from "vitest";
import { planSentenceMerge } from "../src/merge/sentence-merge.js";

describe("sentence merge", () => {
  it("applies edits to different sentences and keeps a same-sentence clash on the base wording", () => {
    const split = planSentenceMerge(
      "The fee is fifty percent. The term is one year.",
      "The fee is ten percent. The term is one year.",
      "The fee is fifty percent. The term is two years.",
      "Left Counsel",
      "Right Counsel",
    );
    expect(split.conflict).toBe(false);
    expect(split.predicted).toBe("The fee is ten percent. The term is two years.");

    const clash = planSentenceMerge(
      "The fee is fifty percent.",
      "The fee is ten percent.",
      "The fee is two percent.",
      "Left Counsel",
      "Right Counsel",
    );
    expect(clash.conflict).toBe(true);
    expect(clash.predicted).toBe("The fee is fifty percent.");
  });

  it("does not guess when the sentence counts differ", () => {
    const plan = planSentenceMerge(
      "The fee is fifty percent. The term is one year.",
      "The fee is ten percent.",
      "The fee is fifty percent. The term is one year.",
      "Left Counsel",
      "Right Counsel",
    );
    expect(plan.conflict).toBe(true);
    expect(plan.hasEdits).toBe(false);
    expect(plan.predicted).toBe("The fee is fifty percent. The term is one year.");
  });
});
