# Reference

Long-form notes for mergeclause: measured command output, torture cases, the comparison table, and the license check. The short page is the repository [README](../README.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/banner-dark.svg">
  <img alt="mergeclause. Headless version control for Word and PDF contracts." src="../assets/banner-light.svg">
</picture>

<p align="center">
  <a href="../LICENSE"><img alt="License AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-0e6b56"></a>
  <a href="https://github.com/AnmolSahai/mergeclause/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/AnmolSahai/mergeclause/actions/workflows/ci.yml/badge.svg"></a>
  <a href="../.nvmrc"><img alt="Node.js 22 or newer" src="https://img.shields.io/badge/node-%3E%3D22-0e6b56"></a>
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

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/merge-dark.svg">
  <img alt="Three-way merge diagram. Tax Counsel and Privacy Counsel each contribute a tracked change. The liability clause stays at twelve (12) months with one conflict comment. Exit 2." src="../assets/merge-light.svg">
</picture>

The figure is one measured merge, not case 01. It uses the case 01 tax and privacy sentences and, on the liability clause, the case 07 overlap (eighteen months versus six). That run printed `1 conflict(s)` and exited 2. Case 01 by itself is `0 conflict(s)`, exit 0.

Tax Counsel's tracked change deletes `taxes.` and inserts `taxes, except sales taxes which Customer shall pay.` Privacy Counsel inserts `the CCPA and `. The overlapping liability sentence stays as the base text. The comment author is `mergeclause`. A conflict comment now names the clause by its heading, not by the internal path alone. Case 07, which is the same liability overlap, prints:

```text
Conflict 1: 2. Liability (path 2)
```

The margin comment starts `Conflict 1: both sides edited 2. Liability.`

<img alt="LibreOffice rendering of the merged document. The tax sentence shows a deletion and an insertion. The privacy sentence shows an insertion of the CCPA and." src="../assets/merged-tracked-changes.png">

LibreOffice 24.2.7 drew this body crop from the merged `.docx`. Struck text is the deletion. Underlined text is the insertion. Microsoft Word has not opened this file.

```text
semantic diff  torture-tests/fixtures/02-sneaky-pdf-return/msa.docx  ->  torture-tests/fixtures/02-sneaky-pdf-return/return.pdf
1 legal change(s), 0 suppressed

3  [SILENT_EDIT, NUMERIC_MUTATION, NEGATION_FLIP]
  - 3. Liability. The total aggregate liability of Provider shall not exceed the fees paid in the twelve (12) months preceding the claim.
  + 3. Liability. The total aggregate liability of Provider shall exceed the fees paid in the three (3) months preceding the claim.
0
```

<img alt="Terminal output of mergeclause diff --semantic. One legal change: SILENT_EDIT, NUMERIC_MUTATION, NEGATION_FLIP. twelve (12) months becomes three (3) months, and not is removed. Engine median 5.414 ms." src="../assets/terminal-diff.svg">

The timing under the transcript is from this machine, Node v22.23.5, on 2026-12-09. `pnpm run bench:02` measured the diff itself at a median of 5.414 ms over 5 samples. The `pnpm exec mergeclause` process, startup included, had a median of 570.9 ms over 7 samples.

## Quickstart

`diff` prints changes and exits 0. A playbook failure is exit 1. A merge with conflicts is exit 2. Usage errors exit 3.

```bash
npx mergeclause diff contract.docx return.pdf --semantic
npx mergeclause merge --base base.docx --left left.docx --right right.docx --out merged.docx
npx mergeclause check --rules playbook.yaml contract.docx
```

<details>
<summary>Run from source</summary>

Node.js 22 or newer, and pnpm 10.33.4 (`packageManager` in `package.json`).

```bash
git clone https://github.com/AnmolSahai/mergeclause.git
cd mergeclause
pnpm install
pnpm build
pnpm generate-fixtures
```

`pnpm build` writes the CLI to `packages/cli/dist/index.js`. `pnpm generate-fixtures` writes the synthetic contracts under `torture-tests/fixtures/` (gitignored). Case 09 is already in the repository.

```bash
node packages/cli/dist/index.js diff \
  torture-tests/fixtures/02-sneaky-pdf-return/msa.docx \
  torture-tests/fixtures/02-sneaky-pdf-return/return.pdf \
  --semantic
```

Case 01 applies both reviewer edits. Nothing overlaps, so the exit status is 0.

```bash
mkdir -p torture-tests/out
node packages/cli/dist/index.js merge \
  --base torture-tests/fixtures/01-parallel-tax-privacy/base.docx \
  --left torture-tests/fixtures/01-parallel-tax-privacy/tax.docx \
  --right torture-tests/fixtures/01-parallel-tax-privacy/privacy.docx \
  --out torture-tests/out/01.docx \
  --conflicts torture-tests/out/01.conflicts.json \
  --left-author "Tax Counsel" \
  --right-author "Privacy Counsel"
```

```text
0 conflict(s) -> torture-tests/out/01.docx
0
```

Case 07 edits the same clause on both sides. The base sentence stays, one comment quotes both proposals, and the exit status is 2.

```bash
node packages/cli/dist/index.js merge \
  --base torture-tests/fixtures/07-overlap-conflict/base.docx \
  --left torture-tests/fixtures/07-overlap-conflict/left.docx \
  --right torture-tests/fixtures/07-overlap-conflict/right.docx \
  --out torture-tests/out/07.docx \
  --conflicts torture-tests/out/07.conflicts.json \
  --left-author "Left Counsel" \
  --right-author "Right Counsel"
```

```text
1 conflict(s) -> torture-tests/out/07.docx
2
```

```bash
node packages/cli/dist/index.js check \
  --rules torture-tests/playbook.yaml \
  torture-tests/fixtures/08-playbook/clean.docx
```

```text
playbook check passed
0
```

```bash
node packages/cli/dist/index.js check \
  --rules torture-tests/playbook.yaml \
  torture-tests/fixtures/08-playbook/violations.docx
```

```text
dangling-ref:9.9  4  dangling cross-reference Section 9.9
governing-law  3  must contain "State of Delaware"
liability-months  2  36 months exceeds cap 12
undefined-term:Indemnified Party  4  undefined capitalized term "Indemnified Party"
1
```

The commit hash covers the timestamp, so a second run mints different hashes. This is one run on 2026-12-09. Blame attributes the sales-tax sentence to `tax edit` and the other clauses to `baseline`.

```bash
mkdir -p torture-tests/out
cp torture-tests/fixtures/01-parallel-tax-privacy/base.docx torture-tests/out/contract.docx
node packages/cli/dist/index.js init
node packages/cli/dist/index.js commit -m "baseline" torture-tests/out/contract.docx
cp torture-tests/fixtures/01-parallel-tax-privacy/tax.docx torture-tests/out/contract.docx
node packages/cli/dist/index.js commit -m "tax edit" torture-tests/out/contract.docx
node packages/cli/dist/index.js log
node packages/cli/dist/index.js blame torture-tests/out/contract.docx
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

From a checkout, the MCP server is `node packages/cli/dist/index.js mcp`.

</details>

## Redline text, revisions, and trace

Same-sentence edits that are not identical are a conflict. The base sentence stays, with a margin comment. mergeclause does not splice both wordings into one sentence, which is how other tools produced text nobody wrote. Edits to different sentences in the same paragraph are applied as tracked changes under each author. A later numbered item is not a move just because an earlier item was inserted or deleted.

`w:date` is written as `YYYY-MM-DDThh:mm:ssZ`. An existing `w16du:dateUtc` is copied through with its author and date.

```bash
mergeclause text redline.docx --accepted
mergeclause text redline.docx --rejected
mergeclause revisions redline.docx --json
mergeclause accept redline.docx --out accepted.docx
mergeclause reject redline.docx --out rejected.docx --author "Tax Counsel"
mergeclause trace --base base.docx --left left.docx --right right.docx --merged merged.docx --json
```

`text` prints body paragraphs. `--accepted` keeps insertions and drops deletions. `--rejected` does the opposite. `accept` and `reject` write a new `.docx` and can limit the change to one author. `trace` exits 1 when accepted text is not the base, either side, or a non-overlapping sentence merge.

The same operations are MCP tools `doc_read_text`, `doc_list_revisions`, `doc_accept_revisions`, `doc_reject_revisions`, and `doc_trace_merge`.

## Deploy

### npx

```bash
npx mergeclause diff contract.docx return.pdf --semantic
```

Check the published version with `npm view mergeclause version`. To run the build from your checkout, use `node packages/cli/dist/index.js`.

### Deploy on Docker

```bash
docker build -t mergeclause .
docker run --rm -v "$PWD:/work" -w /work mergeclause diff a.docx b.pdf
```

[docs/deploy/docker.md](deploy/docker.md)

### Deploy on Cloudflare Workers

```bash
pnpm install --frozen-lockfile
pnpm --dir deploy/cloudflare exec wrangler deploy
```

[docs/deploy/cloudflare.md](deploy/cloudflare.md)

## MCP

The same JSON works for Claude Code (`.mcp.json`) and Cursor (`.cursor/mcp.json`).

```json
{
  "mcpServers": {
    "mergeclause": {
      "command": "npx",
      "args": ["-y", "mergeclause", "mcp"]
    }
  }
}
```

The server name is `mergeclause`, version `0.2.0`. The stdio server exposes these tools:

| Tool | What it does |
| --- | --- |
| `doc_semantic_diff` | Semantic diff of two `.docx` or `.pdf` files. Formatting and renumbering are suppressed. |
| `doc_three_way_merge` | Three-way merge into native tracked changes. Overlaps become margin comments. |
| `doc_resolve_conflict` | Re-run the merge with `left`, `right`, or `base` for conflict ids. |
| `doc_lint_playbook` | Lint a contract against a YAML playbook. The JSON includes a status and an exit code. |
| `doc_clause_blame` | Blame clauses in a `.mergeclause` repository. |
| `doc_read_text` | Accepted or rejected plain text of a redlined `.docx`. Read-only. |
| `doc_list_revisions` | Revisions with author, date, type, location, and counts. Read-only. |
| `doc_accept_revisions` | Accept every revision, or one author, into a new file. |
| `doc_reject_revisions` | Reject every revision, or one author, into a new file. |
| `doc_trace_merge` | Accepted text in a merge that is not traceable to base, left, or right. Read-only. |
| `license_status` | Read the local Community or commercial license. Offline and read-only. It does not phone home. |

### Hosted

`https://mcp.mergeclause.com/mcp` is the hosted server. Add that URL in Cursor, Claude, or ChatGPT. Nothing is installed. The free plan is 50 tool calls per UTC month. The paid plan is $19/month for 1,000. Setup for each client is in [docs/hosted-mcp.md](hosted-mcp.md).

The Free plan may store documents. The Hosted plan ($19/month) has no data storage. Clause history and blame are not on this server. It stores the account email, a hash of each API key, the plan, Stripe customer and subscription ids, OAuth grants, and the monthly tool-call count.

## Torture tests

`torture-tests/generate.ts` builds cases 01–08. Those fixtures are gitignored. Case 09 is a Word file committed under `torture-tests/09-real-world-msa/`.

| Case | What a passing run proves |
| --- | --- |
| `01-parallel-tax-privacy` | Tax and privacy edits both land as tracked changes under the requested authors. Services, fees, liability, and governing law stay byte-identical to base. No conflicts. |
| `02-sneaky-pdf-return` | The liability clause is `SILENT_EDIT`, `NUMERIC_MUTATION`, and `NEGATION_FLIP` (12 months to 3 months, `not` removed). Services, fees, and term are not legal changes. The header, footer, page numbers, `fi` ligature, and soft hyphen are not edits. |
| `03-broken-cross-refs` | The renamed defined term is `DEFINED_TERM_DRIFT`. `Section 1.3` dangles. `Section 2.1` now points at a different clause. Renumbered and moved clauses with the same body are suppressed. |
| `04-comments-both-sides` | The base comment survives on governing law. Tax Counsel's comment stays on the taxes clause, and Privacy Counsel's comment stays on the privacy clause, including the text span each covered. Both sides also used comment id 0, and both comments are kept under new ids. `commentsExtended` and `people` contain every author. Untouched paragraphs stay byte-identical. |
| `05-nested-numbering` | `1.1(a)(ii)` keeps its numbering. The `R&D <core>` edit is escaped. The other numbered paragraphs stay byte-identical. |
| `06-preexisting-tracked-change` | The paragraph that already had revision ids 1 and 2 stays byte-identical. The notice edit uses ids 3 and 4. |
| `07-overlap-conflict` | Exit condition is a conflict. The base liability sentence stays. A margin comment quotes both proposals. Resolving id `1` to `left` applies the left text and clears the conflict. |
| `08-playbook` | `clean.docx` has no violations. `violations.docx` reports the Delaware lock, the 36-month cap, `Indemnified Party`, and `Section 9.9`, in that order. |
| `09-real-world-msa` | Common Paper Cloud Service Agreement cover page and standard terms (CC BY 4.0), saved by Microsoft Word. Tax Counsel and Privacy Counsel edits land inside the existing runs. The pilot length overlaps and becomes one conflict comment. `left.docx` and `right.docx` are read from disk and are not regenerated. |

```bash
pnpm test
pnpm run word-gate   # .NET 8 SDK and LibreOffice Writer
pnpm run bench:02
```

`pnpm test` generates fixtures in a temp directory and runs the cases. `word-gate` writes `torture-tests/out/merged/*.docx`. The pass conditions are also in [evaluate.md](../evaluate.md).

### Word compatibility

CI does not run Microsoft Word. `pnpm run word-gate` validates each merged `.docx` with the Open XML SDK (`DocumentFormat.OpenXml` 3.2.0), round-trips it through LibreOffice Writer, and greps the LibreOffice PDF export log for an annotation bounding-box warning. A green gate means the package validates and LibreOffice could reopen the redlines. It does not mean Word accepted the file. Microsoft Word has not opened these files. CI uploads `torture-tests/out/merged/*.docx` for that check.

If the merged package contains `w:customXml`, mergeclause adds a warning to stderr and to `conflicts.json` under `warnings`: Word will strip the wrapper and keep the contents. Word removed custom XML markup after the 2009 i4i ruling. The warning is not a merge failure, and the text inside the wrapper stays in the document.

## Where mergeclause fits

mergeclause is the headless merge, diff, lint, and history step you call from CI or an agent. The columns are the job each project publishes.

| | [mergeclause](https://github.com/AnmolSahai/mergeclause) | [SuperDoc](https://github.com/superdoc/docx-editor) | [Docxodus](https://github.com/JSv4/Docxodus) | [Draftable](https://api.draftable.com/) | [Litera Compare](https://support.litera.com/article/Introducing-Litera-Compare-for-Word-676437) |
| --- | --- | --- | --- | --- | --- |
| Role | Headless 3-way merge, semantic diff, playbook CI, clause history | DOCX editor and editing SDK, in the browser or headless | OOXML toolkit: render, edit, and a two-document redline | Comparison product: viewer, redline, and Word output | Desktop comparison suite for Word and PDF |
| Merge | 3-way. Non-overlapping edits become `w:ins` / `w:del`. An overlap becomes one comment. | Edits the document that is open, including tracked changes | Two-document compare into native tracked changes, including moves | Two files in, a comparison out. The desktop app can open Word tracked changes. | One original against up to five modified versions, reviewed in the app |
| DOCX and PDF | Five legal tags. Formatting and renumbering are suppressed. | Editing and review of DOCX | Structural DOCX compare, HTML, and markdown with stable ids | Cross-format comparison, including Word and PDF | Text, tables, images, and comments. PDF is converted, or compared as PDF. |
| From CI | `check` and `merge` exit codes. Runs in your process. | SDK and MCP you host yourself | Library, CLI, and MCP | Hosted comparison API, plus desktop apps | Desktop application |
| History | `.mergeclause` commit, log, and blame | Document history in the editing session | Undo in the editing session | The comparison result | Change list for that comparison |
| License | AGPL-3.0, free Community license, or paid commercial license | AGPL-3.0, plus a commercial license for proprietary deployments | MIT | Commercial product | Commercial product |

## Licenses

Three ways to use mergeclause. The check never blocks or changes a command.

| License | Price | Who |
| --- | --- | --- |
| [AGPL-3.0](../LICENSE) | Free | Open source. Comply with the AGPL. |
| [Community](../COMMUNITY_LICENSE.md) | Free | An organization under US$1M annual gross revenue, with 5 or fewer developers using mergeclause, that is not a government entity and has not raised more than US$3M in outside funding. Self-attested. Same use rights as the paid license. No support commitment. |
| [Commercial](../COMMERCIAL_LICENSE.md) | $499/month or $4,990/year | Everyone else who wants those commercial rights. No time-limited free trial. |

The key is `MERGECLAUSE_LICENSE`, or `$XDG_CONFIG_HOME/mergeclause/license` (`~/.config/mergeclause/license` when `XDG_CONFIG_HOME` is unset).

```bash
mergeclause license
mergeclause license verify --json
mergeclause license --online
```

`mergeclause license` prints `Community license: {company or email} · valid until {date}` for a key whose `plan` is `community`. Any other plan prints `Licensed to {company or email} · {plan} · valid until {date}`. It also prints `No commercial license found (open-source AGPLv3 use is free)`, `Invalid or expired license key`, or `license verification not configured`. Exit status is 0 when there is no key or the key is valid. Exit status is 1 only when this command is run and the key is invalid or expired. No other command reads the network. `--online` POSTs `{ "key" }` to `https://mergeclause.com/api/license/verify` and prints `active`, `past_due`, `canceled`, or `unknown`. A canceled key is `valid: false`. If that request fails, the offline result still prints.

Library callers use `licenseStatus()` from `mergeclause-core`. The MCP tool `license_status` is the same check, offline and read-only.

The production public key is the `default` entry in [`packages/core/src/license-keys.ts`](../packages/core/src/license-keys.ts). Its RFC 7638 thumbprint is `bKl4XEmK7Suk8LGcHCyX0fhd_UFs0dPqOuFCCNUPBIY`. A token with no `kid` uses that entry. A token `kid` equal to the thumbprint of `x` matches the same key. Details are in [docs/commercial-license.md](commercial-license.md).

## License

AGPL-3.0, plus the free [Community license](../COMMUNITY_LICENSE.md) for a qualifying organization, plus a paid commercial license at $499/month or $4,990/year. See [Licenses](#licenses) and [COMMERCIAL_LICENSE.md](../COMMERCIAL_LICENSE.md).

Users of this repository receive it under the AGPL. Contributions are also licensed to the maintainer under the individual [Contributor License Agreement](../CLA.md), which is a draft pending attorney review. See [CONTRIBUTING.md](../CONTRIBUTING.md).

## Security

Report a vulnerability in private: [SECURITY.md](../SECURITY.md).

## Layout

- `packages/core` (`mergeclause-core`) parses `.docx` and PDF, aligns clauses, tags the diff, lints the playbook, writes the three-way OOXML merge, and stores `.mergeclause`.
- `packages/cli` (`mergeclause`) is `init`, `commit`, `log`, `blame`, `diff`, `merge`, `text`, `revisions`, `accept`, `reject`, `trace`, `check`, `license`, and `mcp`.
- `packages/mcp` (`mergeclause-mcp`) serves the `doc_*` tools and read-only `license_status` over stdio, or streamable HTTP with `mergeclause-mcp --http`.
- `deploy/cloudflare` is the self-host Worker (`POST /diff`, `POST /merge`, `POST /lint`, and `/mcp`) and, with `wrangler.hosted.jsonc`, the hosted MCP server. The hosted config stores accounts and monthly call counts. The Free plan may store documents. The Hosted plan ($19/month) has no data storage.
- `torture-tests` generates the fixtures and holds the end-to-end cases.
- `tools/ooxml-validate` is the Open XML SDK checker used by `word-gate`.
- `assets` holds the banner, wordmark, terminal transcript, and merge diagram.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/wordmark-dark.svg">
    <img alt="mergeclause wordmark" src="../assets/wordmark-light.svg" width="248">
  </picture>
</p>
