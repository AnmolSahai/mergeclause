import { describe, expect, it } from "vitest";
import { assignNumbering, classifyParen } from "../src/ast/numbering.js";
import { listNumberingForParagraphs } from "../src/ooxml/word-numbering.js";
import { numPr } from "../src/ooxml/build-docx.js";
import { PRODUCT_SLUG } from "../src/product.js";
import { readFileSync } from "node:fs";
import { planRevisionIds } from "../src/ooxml/revision-ids.js";

describe("numbering", () => {
  it("parses multi-level legal labels and stacks relative markers", () => {
    const numbered = assignNumbering([
      "1. Definitions",
      "1.1 General principles apply.",
      "1.1(a) Subsidiaries are included.",
      "(i) Wholly owned subsidiaries qualify.",
      "(ii) Majority owned subsidiaries qualify.",
      "(b) Affiliates are included.",
      "2. Term. The term is one year.",
      "12 months of fees are due on invoice.",
    ]);
    expect(numbered.map((item) => item.numbering?.label ?? null)).toEqual([
      "1",
      "1.1",
      "1.1(a)",
      "1.1(a)(i)",
      "1.1(a)(ii)",
      "1.1(b)",
      "2",
      null,
    ]);
    expect(numbered[3]?.numbering?.inherited).toBe(true);
    expect(numbered[2]?.body).toBe("Subsidiaries are included.");
    expect(numbered[7]?.body).toBe("12 months of fees are due on invoice.");
  });

  it("stacks Word list numbering when the paragraph text has no label", () => {
    const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2"/></w:lvl><w:lvl w:ilvl="2"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="(%3)"/></w:lvl><w:lvl w:ilvl="3"><w:start w:val="1"/><w:numFmt w:val="lowerRoman"/><w:lvlText w:val="(%4)"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
    const paragraphs = [
      `<w:p>${numPr(0)}<w:r><w:t>Definitions</w:t></w:r></w:p>`,
      `<w:p>${numPr(1)}<w:r><w:t>General principles apply.</w:t></w:r></w:p>`,
      `<w:p>${numPr(2)}<w:r><w:t>Subsidiaries are included.</w:t></w:r></w:p>`,
      `<w:p>${numPr(3)}<w:r><w:t>Wholly owned subsidiaries qualify.</w:t></w:r></w:p>`,
      `<w:p>${numPr(3)}<w:r><w:t>Majority owned subsidiaries qualify.</w:t></w:r></w:p>`,
    ];
    expect(listNumberingForParagraphs(paragraphs, numbering).map((item) => item?.label ?? null)).toEqual([
      "1",
      "1.1",
      "1.1(a)",
      "1.1(a)(i)",
      "1.1(a)(ii)",
    ]);
  });

  it("treats (i) after (h) as an alpha letter and (ii) as roman", () => {
    expect(classifyParen("i", [{ kind: "alpha", raw: "h" }])).toBe("alpha");
    expect(classifyParen("i", [{ kind: "alpha", raw: "a" }])).toBe("roman");
    expect(classifyParen("ii", [])).toBe("roman");
    expect(classifyParen("v", [{ kind: "alpha", raw: "u" }])).toBe("alpha");
  });
});

describe("revision ids", () => {
  it("keeps frozen ids and continues monotonically after them", () => {
    const plan = planRevisionIds([
      { kind: "frozen", id: 1 },
      { kind: "frozen", id: 2 },
      { kind: "new" },
      { kind: "new" },
    ]);
    expect(plan.ids).toEqual([1, 2, 3, 4]);
    expect(plan.monotonic).toBe(true);
  });
});

describe("product slug", () => {
  it("matches the package names", () => {
    const expected: Record<string, string> = {
      core: "mergeclause-core",
      cli: PRODUCT_SLUG,
      mcp: "mergeclause-mcp",
    };
    for (const [folder, name] of Object.entries(expected)) {
      const pkg = JSON.parse(readFileSync(new URL(`../../${folder}/package.json`, import.meta.url), "utf8")) as { name: string };
      expect(pkg.name).toBe(name);
    }
    const cli = JSON.parse(readFileSync(new URL("../../cli/package.json", import.meta.url), "utf8")) as { bin: Record<string, string> };
    expect(cli.bin[PRODUCT_SLUG]).toBe("./dist/index.js");
  });
});
