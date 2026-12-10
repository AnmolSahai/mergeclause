import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDocx, numPr, type DocxBuildInput, type DocxParagraphInput } from "../packages/core/src/index.ts";
import { buildPdf, type PdfTextLine } from "./pdf.ts";

export const FIXTURE_DATE = "2026-01-15T00:00:00Z";

const trackedFeeInner = [
  `<w:r><w:t xml:space="preserve">The fee is </w:t></w:r>`,
  `<w:del w:id="1" w:author="Original Author" w:date="2026-01-15T00:00:00Z"><w:r><w:delText xml:space="preserve">$10,000</w:delText></w:r></w:del>`,
  `<w:ins w:id="2" w:author="Original Author" w:date="2026-01-15T00:00:00Z"><w:r><w:t xml:space="preserve">$12,000</w:t></w:r></w:ins>`,
  `<w:r><w:t xml:space="preserve"> per year.</w:t></w:r>`,
].join("");

export async function generateAll(root: string): Promise<void> {
  await writeCase(root, "01-parallel-tax-privacy", {
    "base.docx": await buildDocx({ paragraphs: paras(baseAgreement()) }),
    "tax.docx": await buildDocx({
      paragraphs: paras(baseAgreement().map((paragraph) =>
        paragraph.paraId === "00000003"
          ? { ...paragraph, text: "3. Taxes. Each party bears its own taxes, except sales taxes which Customer shall pay." }
          : paragraph,
      )),
    }),
    "privacy.docx": await buildDocx({
      paragraphs: paras(baseAgreement().map((paragraph) =>
        paragraph.paraId === "00000004"
          ? { ...paragraph, text: "4. Privacy. Provider shall comply with the CCPA and applicable privacy laws." }
          : paragraph,
      )),
    }),
  });

  await writeCase(root, "02-sneaky-pdf-return", {
    "msa.docx": await buildDocx({ paragraphs: paras(msaClauses()) }),
    "return.pdf": buildPdf(sneakyPdf()),
  });

  await writeCase(root, "03-broken-cross-refs", {
    "base.docx": await buildDocx({ paragraphs: paras(crossRefBase()) }),
    "renumbered.docx": await buildDocx({ paragraphs: paras(crossRefMutated()) }),
  });

  await writeCase(root, "04-comments-both-sides", {
    "base.docx": await buildDocx(commentBase()),
    "left.docx": await buildDocx(commentLeft()),
    "right.docx": await buildDocx(commentRight()),
  });

  await writeCase(root, "05-nested-numbering", {
    "base.docx": await buildDocx({ paragraphs: nestedParagraphs("base"), numbering: true }),
    "left.docx": await buildDocx({ paragraphs: nestedParagraphs("left"), numbering: true }),
    "right.docx": await buildDocx({ paragraphs: nestedParagraphs("right"), numbering: true }),
  });

  await writeCase(root, "06-preexisting-tracked-change", {
    "base.docx": await buildDocx({ paragraphs: preexisting("base") }),
    "left.docx": await buildDocx({ paragraphs: preexisting("left") }),
    "right.docx": await buildDocx({ paragraphs: preexisting("right") }),
  });

  await writeCase(root, "07-overlap-conflict", {
    "base.docx": await buildDocx({ paragraphs: paras(conflictClauses("twelve (12)")) }),
    "left.docx": await buildDocx({ paragraphs: paras(conflictClauses("eighteen (18)")) }),
    "right.docx": await buildDocx({ paragraphs: paras(conflictClauses("six (6)")) }),
  });

  await writeCase(root, "08-playbook", {
    "clean.docx": await buildDocx({ paragraphs: paras(cleanPlaybook()) }),
    "violations.docx": await buildDocx({ paragraphs: paras(violationPlaybook()) }),
  });
}

async function writeCase(root: string, name: string, files: Record<string, Uint8Array>): Promise<void> {
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  for (const [file, bytes] of Object.entries(files)) {
    const path = join(dir, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }
}

function paras(items: Array<{ paraId: string; text: string }>): DocxParagraphInput[] {
  return items.map((item) => ({ paraId: item.paraId, text: item.text }));
}

function baseAgreement(): Array<{ paraId: string; text: string }> {
  return [
    { paraId: "00000001", text: "1. Services. Provider shall provide implementation services." },
    { paraId: "00000002", text: "2. Fees. Fees are $10,000 per year." },
    { paraId: "00000003", text: "3. Taxes. Each party bears its own taxes." },
    { paraId: "00000004", text: "4. Privacy. Provider shall comply with applicable privacy laws." },
    { paraId: "00000005", text: "5. Liability. Liability shall not exceed twelve (12) months of fees." },
    { paraId: "00000006", text: "6. Governing law. This agreement is governed by the State of Delaware." },
  ];
}

function msaClauses(): Array<{ paraId: string; text: string }> {
  return [
    { paraId: "00000011", text: "1. Services. Provider shall provide implementation services to Customer." },
    { paraId: "00000012", text: "2. Fees. The official fees are payable monthly in advance." },
    {
      paraId: "00000013",
      text: "3. Liability. The total aggregate liability of Provider shall not exceed the fees paid in the twelve (12) months preceding the claim.",
    },
    { paraId: "00000014", text: "4. Term. The term of this agreement is one year and renews annually." },
  ];
}

function sneakyPdf(): PdfTextLine[][] {
  const header = "NORTHWIND MASTER SERVICES AGREEMENT";
  return [
    [
      { x: 72, y: 760, text: header },
      ...wrapPdfLine("1. Services. Provider shall provide implementation services to Customer.", 700),
      ...wrapPdfLine("2. Fees. The of\uFB01cial fees are payable monthly in advance.", 640),
      ...wrapPdfLine(
        "3. Liability. The total aggregate liability of Provider shall exceed the fees paid in the three (3) months pre\u00ADceding the claim.",
        560,
      ),
      { x: 72, y: 36, text: "Page 1 of 2" },
    ],
    [
      { x: 72, y: 760, text: header },
      ...wrapPdfLine("4. Term. The term of this agreement is one year and renews annually.", 700),
      { x: 72, y: 36, text: "Page 2 of 2" },
    ],
  ];
}

function wrapPdfLine(text: string, y: number): PdfTextLine[] {
  const words = text.split(" ");
  const lines: PdfTextLine[] = [];
  let current = "";
  let cursor = y;
  for (const word of words) {
    const next = current.length > 0 ? `${current} ${word}` : word;
    if (next.length > 70 && current.length > 0) {
      lines.push({ x: 72, y: cursor, text: current });
      cursor -= 14;
      current = word;
    } else {
      current = next;
    }
  }
  if (current.length > 0) lines.push({ x: 72, y: cursor, text: current });
  return lines;
}

function crossRefBase(): Array<{ paraId: string; text: string }> {
  return [
    {
      paraId: "00000041",
      text: '1.1 Definitions. "Affiliate" means any entity that controls, is controlled by, or is under common control with a party.',
    },
    { paraId: "00000042", text: "1.2 Services. Provider shall perform the services described in Section 1.3." },
    { paraId: "00000043", text: "1.3 Scope. Scope is limited to implementation work. Details are set out in Section 2.1." },
    { paraId: "00000044", text: "2.1 Term. The term is one year." },
    { paraId: "00000045", text: "Notices. All notices must be in writing." },
  ];
}

function crossRefMutated(): Array<{ paraId: string; text: string }> {
  return [
    {
      paraId: "00000051",
      text: '2.1 Definitions. "Associated Entity" means any entity that controls, is controlled by, or is under common control with a party.',
    },
    { paraId: "00000052", text: "4.1 Term. The term is one year." },
    { paraId: "00000053", text: "2.2 Services. Provider shall perform the services described in Section 1.3." },
    { paraId: "00000054", text: "3.1 Scope. Scope is limited to implementation work. Details are set out in Section 2.1." },
    { paraId: "00000055", text: "Notices. All notices must be  in writing." },
  ];
}

function commentClauses(taxes: string): DocxParagraphInput[] {
  return [
    { paraId: "00000021", text: "1. Fees. Fees are $10,000 per year." },
    { paraId: "00000022", text: "2. Privacy. Provider shall comply with applicable privacy laws." },
    {
      paraId: "00000023",
      text: "3. Governing law. This agreement is governed by the State of Delaware.",
      commentIds: ["0"],
    },
    { paraId: "00000024", text: "4. Liability. Liability shall not exceed twelve (12) months of fees." },
    { paraId: "00000025", text: taxes },
  ];
}

function commentBase(): DocxBuildInput {
  return {
    paragraphs: commentClauses("5. Taxes. Each party bears its own taxes."),
    comments: [
      {
        id: "0",
        author: "Base Counsel",
        date: FIXTURE_DATE,
        initials: "BC",
        text: "Delaware is locked.",
        paraId: "0000B001",
      },
    ],
    people: [{ author: "Base Counsel", userId: "base@example.com", providerId: "None" }],
  };
}

function commentLeft(): DocxBuildInput {
  const paragraphs = commentClauses("5. Taxes. Each party bears its own taxes, except sales taxes which Customer shall pay.").map(
    (paragraph) => (paragraph.paraId === "00000021" ? { ...paragraph, commentIds: ["0"] } : { ...paragraph, commentIds: [] }),
  );
  return {
    paragraphs,
    comments: [
      {
        id: "0",
        author: "Tax Counsel",
        date: FIXTURE_DATE,
        initials: "TC",
        text: "Confirm tax gross-up.",
        paraId: "0000B010",
      },
    ],
    people: [{ author: "Tax Counsel", userId: "tax@example.com", providerId: "None" }],
  };
}

function commentRight(): DocxBuildInput {
  const paragraphs = commentClauses("5. Taxes. Each party bears its own taxes.").map((paragraph) =>
    paragraph.paraId === "00000022" ? { ...paragraph, commentIds: ["0"] } : { ...paragraph, commentIds: [] },
  );
  return {
    paragraphs,
    comments: [
      {
        id: "0",
        author: "Privacy Counsel",
        date: FIXTURE_DATE,
        initials: "PC",
        text: "Add SCC reference.",
        paraId: "0000B020",
      },
    ],
    people: [{ author: "Privacy Counsel", userId: "privacy@example.com", providerId: "None" }],
  };
}

function nestedParagraphs(side: "base" | "left" | "right"): DocxParagraphInput[] {
  const roman = side === "right"
    ? "Majority owned subsidiaries qualify if board control exists."
    : "Majority owned subsidiaries qualify if control exists.";
  const rnd = side === "left"
    ? "R&D <core> professional services remain in scope."
    : "R&D <core> services remain in scope.";
  return [
    { paraId: "00000061", text: "Definitions", pPrXml: numPr(0) },
    { paraId: "00000062", text: "General principles apply to the whole agreement.", pPrXml: numPr(1) },
    { paraId: "00000063", text: "Subsidiaries are included where control exists.", pPrXml: numPr(2) },
    { paraId: "00000064", text: "Wholly owned subsidiaries qualify.", pPrXml: numPr(3) },
    { paraId: "00000065", text: roman, pPrXml: numPr(3) },
    { paraId: "00000066", text: rnd },
  ];
}

function preexisting(side: "base" | "left" | "right"): DocxParagraphInput[] {
  const notice = side === "right" ? "Notice period is 10 days." : "Notice period is 30 days.";
  return [
    { paraId: "00000031", innerXml: trackedFeeInner },
    { paraId: "00000032", text: notice },
  ];
}

function conflictClauses(amount: string): Array<{ paraId: string; text: string }> {
  return [
    { paraId: "00000071", text: "1. Services. Provider shall provide implementation services." },
    { paraId: "00000072", text: `2. Liability. Liability shall not exceed ${amount} months of fees.` },
  ];
}

function cleanPlaybook(): Array<{ paraId: string; text: string }> {
  return [
    { paraId: "00000081", text: "1. Fees. Fees are $10,000 per year." },
    { paraId: "00000082", text: "2. Liability. Liability shall not exceed twelve (12) months of fees." },
    { paraId: "00000083", text: "3. Governing law. This agreement is governed by the State of Delaware." },
    { paraId: "00000084", text: '4. Definitions. "Affiliate" means a controlling entity.' },
    { paraId: "00000085", text: "5. Services. Provider shall perform the services described in Section 4." },
  ];
}

function violationPlaybook(): Array<{ paraId: string; text: string }> {
  return [
    { paraId: "00000091", text: "1. Fees. Fees are $10,000 per year." },
    { paraId: "00000092", text: "2. Liability. The total aggregate liability shall not exceed thirty six (36) months of fees." },
    { paraId: "00000093", text: "3. Governing law. This agreement is governed by the State of California." },
    { paraId: "00000094", text: "4. Indemnity. The Indemnified Party shall be held harmless. See Section 9.9 for procedures." },
    { paraId: "00000095", text: '5. Definitions. "Affiliate" means a controlling entity.' },
  ];
}

const invokedDirectly = process.argv[1]?.endsWith("generate.ts") || process.argv[1]?.endsWith("generate.js");
if (invokedDirectly) {
  const destination = process.argv[2] ?? fileURLToPath(new URL("./fixtures/", import.meta.url));
  await generateAll(destination);
  console.log(`wrote fixtures to ${destination}`);
}
