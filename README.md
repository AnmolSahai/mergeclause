<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg">
  <img alt="mergeclause. Headless version control for Word and PDF contracts." src="assets/banner-light.svg">
</picture>

<p align="center">
  <a href="LICENSE"><img alt="License AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-0e6b56"></a>
  <a href="https://github.com/AnmolSahai/mergeclause/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/AnmolSahai/mergeclause/actions/workflows/ci.yml/badge.svg"></a>
  <a href=".nvmrc"><img alt="Node.js 22 or newer" src="https://img.shields.io/badge/node-%3E%3D22-0e6b56"></a>
</p>

# mergeclause

Headless Git-style version control for Word and PDF contracts.

A TypeScript CLI, library, and MCP server for engineers at legal AI and CLM companies. Two edited copies of a `.docx` merge into native tracked changes, a `.docx` diffs against a PDF, a YAML playbook lints in CI, and clause history lives in `.mergeclause`. There is no editor.

## Why

| Problem | What mergeclause does |
| --- | --- |
| Parallel reviewer collisions | Non-overlapping edits from two `.docx` files become `w:ins` / `w:del` under each author. The same clause edited both ways stays base text, with one margin comment and `conflicts.json`. |
| Stripped redlines and silent PDF edits | A clean PDF is still diffed. Legal edits are tagged `SILENT_EDIT`, `NUMERIC_MUTATION`, `NEGATION_FLIP`, `DEFINED_TERM_DRIFT`, or `BROKEN_CROSS_REF`. Formatting and renumbering are not reported. |
| Non-deterministic LLM checks | A YAML playbook. `check` exits 0 or 1, and the same file and rules produce the same violations. |
| No clause lineage | `init`, `commit`, `log`, and `blame` record which commit introduced the current text of each clause. |

## Quickstart

Node.js 22 or newer, and pnpm 10.33.4 (`packageManager` in `package.json`). The package is not on npm yet. This is the path that works from a checkout.

```bash
git clone https://github.com/AnmolSahai/mergeclause.git
cd mergeclause
pnpm install
pnpm build
pnpm generate-fixtures
```

`pnpm build` writes `packages/cli/dist/index.js`. `pnpm exec mergeclause` runs that file. `pnpm generate-fixtures` writes the synthetic contracts under `torture-tests/fixtures/` (gitignored).

### Diff

`diff` prints changes and exits 0. A playbook failure is exit 1. A merge with conflicts is exit 2. Usage errors exit 3.

```bash
pnpm exec mergeclause diff \
  torture-tests/fixtures/02-sneaky-pdf-return/msa.docx \
  torture-tests/fixtures/02-sneaky-pdf-return/return.pdf \
  --semantic
echo $?
```

```text
semantic diff  torture-tests/fixtures/02-sneaky-pdf-return/msa.docx  ->  torture-tests/fixtures/02-sneaky-pdf-return/return.pdf
1 legal change(s), 0 suppressed

3  [SILENT_EDIT, NUMERIC_MUTATION, NEGATION_FLIP]
  - 3. Liability. The total aggregate liability of Provider shall not exceed the fees paid in the twelve (12) months preceding the claim.
  + 3. Liability. The total aggregate liability of Provider shall exceed the fees paid in the three (3) months preceding the claim.
0
```

<img alt="Terminal output of mergeclause diff --semantic. One legal change: SILENT_EDIT, NUMERIC_MUTATION, NEGATION_FLIP. twelve (12) months becomes three (3) months, and not is removed. Engine median 5.414 ms." src="assets/terminal-diff.svg">

The timing under the transcript is from this machine, Node v22.23.5. `pnpm run bench:02` measured the diff itself at a median of 5.414 ms over 5 samples. The `pnpm exec mergeclause` process, startup included, had a median of 570.9 ms over 7 samples.

### Merge

Case 01 applies both reviewer edits. Nothing overlaps, so the exit status is 0.

```bash
mkdir -p torture-tests/out
pnpm exec mergeclause merge \
  --base torture-tests/fixtures/01-parallel-tax-privacy/base.docx \
  --left torture-tests/fixtures/01-parallel-tax-privacy/tax.docx \
  --right torture-tests/fixtures/01-parallel-tax-privacy/privacy.docx \
  --out torture-tests/out/01.docx \
  --conflicts torture-tests/out/01.conflicts.json \
  --left-author "Tax Counsel" \
  --right-author "Privacy Counsel"
echo $?
```

```text
0 conflict(s) -> torture-tests/out/01.docx
0
```

Case 07 edits the same clause on both sides. The base sentence stays, one comment quotes both proposals, and the exit status is 2.

```bash
pnpm exec mergeclause merge \
  --base torture-tests/fixtures/07-overlap-conflict/base.docx \
  --left torture-tests/fixtures/07-overlap-conflict/left.docx \
  --right torture-tests/fixtures/07-overlap-conflict/right.docx \
  --out torture-tests/out/07.docx \
  --conflicts torture-tests/out/07.conflicts.json \
  --left-author "Left Counsel" \
  --right-author "Right Counsel"
echo $?
```

```text
1 conflict(s) -> torture-tests/out/07.docx
2
```

### Check

```bash
pnpm exec mergeclause check \
  --rules torture-tests/playbook.yaml \
  torture-tests/fixtures/08-playbook/clean.docx
echo $?
```

```text
playbook check passed
0
```

```bash
pnpm exec mergeclause check \
  --rules torture-tests/playbook.yaml \
  torture-tests/fixtures/08-playbook/violations.docx
echo $?
```

```text
dangling-ref:9.9  4  dangling cross-reference Section 9.9
governing-law  3  must contain "State of Delaware"
liability-months  2  36 months exceeds cap 12
undefined-term:Indemnified Party  4  undefined capitalized term "Indemnified Party"
1
```

### History

The commit hash covers the timestamp, so a second run mints different hashes. This is one run on 2026-12-09. Blame attributes the sales-tax sentence to `tax edit` and the other clauses to `baseline`.

```bash
mkdir -p torture-tests/out
cp torture-tests/fixtures/01-parallel-tax-privacy/base.docx torture-tests/out/contract.docx
pnpm exec mergeclause init
pnpm exec mergeclause commit -m "baseline" torture-tests/out/contract.docx
cp torture-tests/fixtures/01-parallel-tax-privacy/tax.docx torture-tests/out/contract.docx
pnpm exec mergeclause commit -m "tax edit" torture-tests/out/contract.docx
pnpm exec mergeclause log
pnpm exec mergeclause blame torture-tests/out/contract.docx
```

```text
initialized .mergeclause
ec2f80a6133b baseline
bf2e80aa463d tax edit
bf2e80aa463d 2026-12-09T15:18:35.481Z tax edit
ec2f80a6133b 2026-12-09T15:18:34.969Z baseline
ec2f80a6133b 1 1. Services. Provider shall provide implementation services.
ec2f80a6133b 2 2. Fees. Fees are $10,000 per year.
bf2e80aa463d 3 3. Taxes. Each party bears its own taxes, except sales taxes which Customer shall pay.
ec2f80a6133b 4 4. Privacy. Provider shall comply with applicable privacy laws.
ec2f80a6133b 5 5. Liability. Liability shall not exceed twelve (12) months of fees.
ec2f80a6133b 6 6. Governing law. This agreement is governed by the State of Delaware.
```

New repositories use `.mergeclause`. If a directory already has `.docgit` and no `.mergeclause`, commands keep using `.docgit`.

### After publish

`mergeclause` is not on npm yet (`npm view mergeclause` returns 404). Once it is published, the same commands are:

```bash
npx mergeclause diff contract.docx return.pdf --semantic
npx mergeclause merge --base base.docx --left left.docx --right right.docx --out merged.docx
npx mergeclause check --rules playbook.yaml contract.docx
```

## What a merge writes

The figure below is one measured merge, not case 01. It uses the case 01 tax and privacy sentences and, on the liability clause, the case 07 overlap (eighteen months versus six). That run printed `1 conflict(s)` and exited 2. Case 01 by itself is the quickstart merge above: `0 conflict(s)`, exit 0.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/merge-dark.svg">
  <img alt="Three-way merge diagram. Tax Counsel and Privacy Counsel each contribute a tracked change. The liability clause stays at twelve (12) months with one conflict comment. Exit 2." src="assets/merge-light.svg">
</picture>

Tax Counsel's tracked change deletes `taxes.` and inserts `taxes, except sales taxes which Customer shall pay.` Privacy Counsel inserts `the CCPA and `. Clause 5 is left as the base sentence. The comment author is `mergeclause`, and the comment text is:

```text
Conflict 1: both sides edited 5. Tax Counsel proposed: 5. Liability. Liability shall not exceed eighteen (18) months of fees.. Privacy Counsel proposed: 5. Liability. Liability shall not exceed six (6) months of fees..
```

The repeated period is what the writer emitted.

<img alt="LibreOffice rendering of the merged document. The tax sentence shows a deletion and an insertion. The privacy sentence shows an insertion of the CCPA and." src="assets/merged-tracked-changes.png">

LibreOffice 24.2.7 drew this from the merged `.docx`. Struck text is the deletion. Underlined text is the insertion. This crop is the document body. A LibreOffice export that also draws the conflict comment placed the note on top of the liability line and reported a bad annotation bounding box, so the comment is quoted above instead of shown here. Microsoft Word has not opened this file.

## MCP

After `pnpm build`, the same JSON works for Claude Code (`.mcp.json`) and Cursor (`.cursor/mcp.json`). The working directory is the repository root.

```json
{
  "mcpServers": { "mergeclause": {
    "command": "node",
    "args": ["packages/cli/dist/index.js", "mcp"]
} } }
```

The server name is `mergeclause`, version `0.1.0`. A stdio `initialize` against that command returned these five tools:

| Tool | What it does |
| --- | --- |
| `doc_semantic_diff` | Semantic diff of two `.docx` or `.pdf` files. Formatting and renumbering are suppressed. |
| `doc_three_way_merge` | Three-way merge into native tracked changes. Overlaps become margin comments. |
| `doc_resolve_conflict` | Re-run the merge with `left`, `right`, or `base` for conflict ids. |
| `doc_lint_playbook` | Lint a contract against a YAML playbook. The JSON includes a status and an exit code. |
| `doc_clause_blame` | Blame clauses in a `.mergeclause` repository. A lone `.docgit` store is still read. |

After publish, the command can be `mergeclause` with args `["mcp"]`, once the bin is on `PATH`.

## Torture tests

`torture-tests/generate.ts` builds every fixture. There are no client documents in this repository.

| Case | What a passing run proves |
| --- | --- |
| `01-parallel-tax-privacy` | Tax and privacy edits both land as tracked changes under the requested authors. Services, fees, liability, and governing law stay byte-identical to base. No conflicts. |
| `02-sneaky-pdf-return` | The liability clause is `SILENT_EDIT`, `NUMERIC_MUTATION`, and `NEGATION_FLIP` (12 months to 3 months, `not` removed). Services, fees, and term are not legal changes. The header, footer, page numbers, `fi` ligature, and soft hyphen are not edits. |
| `03-broken-cross-refs` | The renamed defined term is `DEFINED_TERM_DRIFT`. `Section 1.3` dangles. `Section 2.1` now points at a different clause. Renumbered and moved clauses with the same body are suppressed. |
| `04-comments-both-sides` | The base comment survives. Both sides also used comment id 0, and both comments are kept under new ids. `commentsExtended` and `people` contain every author. Untouched paragraphs stay byte-identical. |
| `05-nested-numbering` | `1.1(a)(ii)` keeps its numbering. The `R&D <core>` edit is escaped. The other numbered paragraphs stay byte-identical. |
| `06-preexisting-tracked-change` | The paragraph that already had revision ids 1 and 2 stays byte-identical. The notice edit uses ids 3 and 4. |
| `07-overlap-conflict` | Exit condition is a conflict. The base liability sentence stays. A margin comment quotes both proposals. Resolving id `1` to `left` applies the left text and clears the conflict. |
| `08-playbook` | `clean.docx` has no violations. `violations.docx` reports the Delaware lock, the 36-month cap, `Indemnified Party`, and `Section 9.9`, in that order. |

```bash
pnpm test
pnpm run word-gate   # .NET 8 SDK and LibreOffice Writer
pnpm run bench:02
```

`pnpm test` generates fixtures in a temp directory and runs the cases. `word-gate` writes `torture-tests/out/merged/*.docx`. The pass conditions are also in [evaluate.md](evaluate.md).

### Word compatibility

CI does not run Microsoft Word. `pnpm run word-gate` validates each merged `.docx` with the Open XML SDK (`DocumentFormat.OpenXml` 3.2.0) and round-trips it through LibreOffice Writer headless. A green gate means the package validates and LibreOffice could reopen the redlines. It does not mean Word accepted the file, paginated it, or drew comment balloons the way the desktop app does. Real Microsoft Word verification is pending. CI uploads `torture-tests/out/merged/*.docx` for that check.

## Where mergeclause fits

mergeclause is the headless merge, diff, lint, and history step you call from CI or an agent. The columns are the job each project publishes.

| | [mergeclause](https://github.com/AnmolSahai/mergeclause) | [SuperDoc](https://github.com/superdoc/docx-editor) | [Docxodus](https://github.com/JSv4/Docxodus) | [Draftable](https://api.draftable.com/) | [Litera Compare](https://support.litera.com/article/Introducing-Litera-Compare-for-Word-676437) |
| --- | --- | --- | --- | --- | --- |
| Role | Headless 3-way merge, semantic diff, playbook CI, clause history | DOCX editor and editing SDK, in the browser or headless | OOXML toolkit: render, edit, and a two-document redline | Comparison product: viewer, redline, and Word output | Desktop comparison suite for Word and PDF |
| Merge | 3-way. Non-overlapping edits become `w:ins` / `w:del`. An overlap becomes one comment. | Edits the document that is open, including tracked changes | Two-document compare into native tracked changes, including moves | Two files in, a comparison out. The desktop app can open Word tracked changes. | One original against up to five modified versions, reviewed in the app |
| DOCX and PDF | Five legal tags. Formatting and renumbering are suppressed. | Editing and review of DOCX | Structural DOCX compare, HTML, and markdown with stable ids | Cross-format comparison, including Word and PDF | Text, tables, images, and comments. PDF is converted, or compared as PDF. |
| From CI | `check` and `merge` exit codes. Runs in your process. | SDK and MCP you host yourself | Library, CLI, and MCP | Hosted comparison API, plus desktop apps | Desktop application |
| History | `.mergeclause` commit, log, and blame | Document history in the editing session | Undo in the editing session | The comparison result | Change list for that comparison |
| License | AGPL-3.0, plus a commercial license for proprietary products | AGPL-3.0, plus a commercial license for proprietary deployments | MIT | Commercial product | Commercial product |

## License

Open source under [AGPL-3.0](LICENSE). Free for open-source projects and for internal evaluation. Production use inside a proprietary or closed-source product needs a commercial license. The price and the grant are in [COMMERCIAL_LICENSE.md](COMMERCIAL_LICENSE.md). This repository does not take payment, and the commercial file has no checkout URL yet.

Contributions require the [CLA](CLA.md). Dependencies stay permissive (MIT, Apache-2.0, BSD, ISC, and the zlib license on transitive `pako`). CI rejects copyleft dependencies.

## Layout

- `packages/core` (`mergeclause-core`) parses `.docx` and PDF, aligns clauses, tags the diff, lints the playbook, writes the three-way OOXML merge, and stores `.mergeclause`.
- `packages/cli` (`mergeclause`) is `init`, `commit`, `log`, `blame`, `diff`, `merge`, `check`, and `mcp`.
- `packages/mcp` (`mergeclause-mcp`) serves the five `doc_*` tools over stdio.
- `torture-tests` generates the fixtures and holds the end-to-end cases.
- `tools/ooxml-validate` is the Open XML SDK checker used by `word-gate`.
- `assets` holds the banner, wordmark, terminal transcript, and merge diagram.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/wordmark-dark.svg">
    <img alt="mergeclause wordmark" src="assets/wordmark-light.svg" width="248">
  </picture>
</p>
