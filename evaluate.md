# Evaluating mergeclause v0.1

Run the synthetic suite. Do not score the tool on real client documents checked into the repo. `pnpm test` generates fixtures from `torture-tests/generate.ts` and checks the behavior below. `pnpm run bench:02` prints the case 02 diff timing. Do not copy a timing from this file; the command is the measurement.

## Cases

| Case | Pass condition |
| --- | --- |
| 01-parallel-tax-privacy | Tax and privacy edits both land as tracked changes under the requested authors. Services, fees, liability, and governing law stay byte-identical to base. No conflicts. |
| 02-sneaky-pdf-return | The liability clause is `SILENT_EDIT` + `NUMERIC_MUTATION` + `NEGATION_FLIP` (12 months to 3 months, `not` removed). Services, fees, and term are not legal changes. Headers, footers, page numbers, the `fi` ligature, and the soft hyphen do not show up as edits. |
| 03-broken-cross-refs | The renamed defined term is `DEFINED_TERM_DRIFT`. `Section 1.3` dangles. `Section 2.1` now points at a different clause. Renumbered and moved clauses with the same body are suppressed, not reported as silent edits. |
| 04-comments-both-sides | Base comment id 0 survives on governing law. Tax Counsel's comment stays on the taxes clause. Privacy Counsel's comment stays on the privacy clause. Both sides also used id 0 and both comments are kept under new ids. `commentsExtended` and `people` contain every author. The untouched fees, liability, and governing-law paragraphs stay byte-identical. |
| 05-nested-numbering | `1.1(a)(ii)` keeps its `w:numPr`. The `R&D <core>` edit is escaped. The other numbered paragraphs stay byte-identical. |
| 06-preexisting-tracked-change | The paragraph that already had revision ids 1 and 2 is byte-identical. The notice edit uses ids 3 and 4. The id sequence is unique and monotonic. |
| 07-overlap-conflict | Exit condition is a conflict. The base liability sentence stays. A margin comment quotes both proposals. Resolving id `1` to `left` applies the left text and clears the conflict. |
| 08-playbook | `clean.docx` has no violations. `violations.docx` reports the Delaware lock, the 36-month cap, `Indemnified Party`, and `Section 9.9`, in that sorted order. |
| 09-real-world-msa | Common Paper Cloud Service Agreement cover page and standard terms (CC BY 4.0), committed as `base.docx`. Tax Counsel and Privacy Counsel edits stay inside the existing runs. The pilot length overlaps and becomes one conflict comment. `left.docx` and `right.docx` are read from disk and are not regenerated. |

Playbook rules live in `torture-tests/playbook.yaml`.

## Word proxy

Microsoft Word is not installed in CI. The proxy is:

1. `tools/ooxml-validate` runs `OpenXmlValidator` from the Open XML SDK on every merged `.docx`.
2. LibreOffice headless converts each merged file to `.docx` again. Tracked changes and author names must still be in the package when the case produced them.
3. For merges that write comments, LibreOffice also exports PDF with notes. The gate fails if that soffice log contains `bad annotation bounding box`.
4. Unit tests assert unique `w:ins` / `w:del` ids, comment anchor integrity, numbering preservation, and byte-identical untouched paragraphs.
5. CI uploads `torture-tests/out/merged/*.docx` so a person can open them in desktop Word.

This does not prove Word pagination, comment balloons, or that Word will not offer to repair the file. The SDK schema and LibreOffice are different codebases. A green gate means the package is well-formed OOXML and that LibreOffice could reopen the redlines. It does not mean Word accepted the file.

The validator uses `FileFormatVersions.Microsoft365`. The Office 2007 schema rejects `w:tblLook` attributes (`w:firstRow` and the rest) that Microsoft Word writes; the unmodified Common Paper file fails that older schema with the same 48 errors.

A local run of `pnpm run word-gate` with LibreOffice 24.2.7 and DocumentFormat.OpenXml 3.2.0 accepted the merged fixtures for cases 01, 04, 05, 06, 07, and 09. After the LibreOffice round-trip, the tracked-change cases still contained `w:ins` or `w:del`, and the expected author strings were still in the package. The soffice log for the PDF export of the comment cases did not contain `bad annotation bounding box`. CI uploads those `.docx` files for a desktop Word check.

## Known v0.1 limits

- PDF clauses have no `paraId`. Alignment is shingle-only.
- A heavily rewritten paragraph with a new `paraId` can be classified as a delete plus an insert if the shingle score falls under the threshold.
- Revision ids inside untouched paragraphs are not renumbered. New ids are chosen so the document-order sequence stays strictly increasing when the frozen ids leave room. A frozen id that is itself out of order cannot be repaired without rewriting that paragraph.
- The playbook's undefined-term rule is a capitalization heuristic with a stop list and `term_allowlist`, not a full definitions grammar.
- `doc_resolve_conflict` re-merges from the three inputs. It does not edit a previously written `.docx` in place.
- There is no Word automation and no license checkout. Publishing is a manual `workflow_dispatch` with `dry_run` defaulting to true.
- LibreOffice 24.2 writes a PDF Popup annotation with no `/Rect` for comments, including comments LibreOffice itself inserted. Poppler then reports `Bad bounding box for annotation`. soffice's own log does not. The comment range in the `.docx` is still a real span, and LibreOffice draws the note in the margin.
