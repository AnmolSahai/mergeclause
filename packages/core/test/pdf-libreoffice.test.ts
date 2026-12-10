import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { semanticDiffFiles } from "../src/diff/semantic.js";

const SOFFICE = findSoffice();

describe.skipIf(!SOFFICE)("docx versus LibreOffice PDF", () => {
  it("matches the docx and still finds the real edits", async () => {
    const root = process.cwd();
    const vendor = join(root, "examples/claude-contract-review-starter/vendor-msa.docx");
    const vendorReturn = join(root, "examples/claude-contract-review-starter/vendor-msa-return.docx");
    const base = join(root, "torture-tests/09-real-world-msa/base.docx");
    const left = join(root, "torture-tests/09-real-world-msa/left.docx");
    const out = mkdtempSync(join(tmpdir(), "mergeclause-lo-"));
    const vendorPdf = convert(vendor, out);
    const returnPdf = convert(vendorReturn, out);
    const basePdf = convert(base, out);
    const leftPdf = convert(left, out);

    const ownVendor = await semanticDiffFiles(vendor, vendorPdf);
    expect(ownVendor.changes).toEqual([]);

    const docxEdits = await semanticDiffFiles(vendor, vendorReturn);
    const pdfEdits = await semanticDiffFiles(vendor, returnPdf);
    expect(pdfEdits.changes.map((change) => change.path).sort()).toEqual(docxEdits.changes.map((change) => change.path).sort());
    expect(pdfEdits.changes).toHaveLength(2);
    expect(pdfEdits.changes.some((change) => change.tags.includes("NEGATION_FLIP") && change.tags.includes("NUMERIC_MUTATION"))).toBe(true);
    expect(pdfEdits.changes.some((change) => change.after.includes("New York"))).toBe(true);

    const ownPaper = await semanticDiffFiles(base, basePdf);
    // The six-clause MSA above is exact. Common Paper's order-form table still
    // leaves a few dozen cell-boundary differences; it used to be about 320.
    expect(ownPaper.changes.length).toBeLessThanOrEqual(60);

    const paperPdf = await semanticDiffFiles(base, leftPdf);
    expect(paperPdf.changes.some((change) => change.after.includes("30 days"))).toBe(true);
    expect(paperPdf.changes.some((change) => change.after.includes("similar charges"))).toBe(true);
    expect(paperPdf.changes.length).toBeLessThan(ownPaper.changes.length + 15);
  }, 180_000);
});

function findSoffice(): string | undefined {
  for (const bin of ["soffice", "libreoffice"]) {
    try {
      execFileSync(bin, ["--version"], { stdio: "ignore" });
      return bin;
    } catch {
      continue;
    }
  }
  return undefined;
}

function convert(docx: string, outDir: string): string {
  const profile = join(outDir, `profile-${basename(docx)}`);
  execFileSync(
    SOFFICE ?? "soffice",
    ["-env:UserInstallation=file://" + profile, "--headless", "--norestore", "--convert-to", "pdf", "--outdir", outDir, docx],
    { stdio: "pipe", timeout: 120_000 },
  );
  return join(outDir, basename(docx).replace(/\.docx$/iu, ".pdf"));
}
