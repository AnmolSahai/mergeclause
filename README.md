# RedlineGit

Working title: **DocGit**. v0.1 package and command name: **redlinegit**.

Headless, Git-style version control for Word and PDF contracts. It is a TypeScript library, a CLI, and an MCP server for engineers at legal AI and CLM companies. There is no browser editor.

redlinegit is a placeholder. `github.com/docgit` is taken. On 2026-12-09:

| Name | npm | GitHub user/org |
| --- | --- | --- |
| clausegit | free | taken (user `Clausegit`) |
| redlinegit | free | free |
| lexgit | free | taken (user `lexgit`) |
| pactgit | free | free |

`redlinegit` is the placeholder because the npm name and the GitHub namespace are both free, and "redline" is the word this audience already uses for tracked-change review. `pactgit` is also free, but it collides with Pact contract testing. Rename by changing `PRODUCT_SLUG` in `packages/core/src/product.ts` and the `@redlinegit/*` package names together. The on-disk store directory is `.docgit`.

## What v0.1 does

- Parses `.docx` into a clause AST that keeps `w14:paraId`, the paragraph path, and multi-level legal numbering (`1.1`, `1.1(a)`, `(i)`).
- Rebuilds PDF text by y-coordinate and strips repeated headers, footers, page numbers, soft hyphens, and ligatures.
- Aligns clauses by `paraId`, then by word-shingle similarity, so moved and renumbered clauses still match.
- Tags legal changes: `SILENT_EDIT`, `NUMERIC_MUTATION`, `NEGATION_FLIP`, `DEFINED_TERM_DRIFT`, `BROKEN_CROSS_REF`. Formatting and renumbering noise is not reported as a legal change.
- Three-way merges non-overlapping edits into a clone of `base.docx` as native `w:ins` / `w:del` tracked changes, attributed with `--left-author` and `--right-author`. Overlaps become Word margin comments plus `conflicts.json`. Untouched paragraphs stay byte-identical. Revision ids stay unique.
- Lints a YAML playbook (locked clauses, numeric caps, undefined capitalized terms, dangling cross-references).
- Stores commits in a content-addressed `.docgit` DAG (`init`, `commit`, `log`, `blame`).

Exit codes: `0` pass, `1` policy violation, `2` merge conflict. Usage errors exit `3`.

## License

Open source under the AGPL-3.0 (`LICENSE`). Read `COMMERCIAL_LICENSE.md` before shipping this inside a proprietary product.

Free for open-source projects and internal evaluation/POCs. Production use inside proprietary or closed-source products requires a commercial license ($499/month, 7-day free trial) at <pricing URL TBD>.

Dependencies are permissive (MIT, Apache-2.0, BSD, ISC, and the zlib license on transitive `pako`). CI rejects copyleft dependencies. Contributions require the CLA in `CLA.md`.

## Quickstart

Requires Node.js 22 and pnpm 10.

```bash
pnpm install
pnpm generate-fixtures
pnpm redlinegit -- diff torture-tests/fixtures/02-sneaky-pdf-return/msa.docx torture-tests/fixtures/02-sneaky-pdf-return/return.pdf --semantic
pnpm redlinegit -- merge \
  --base torture-tests/fixtures/01-parallel-tax-privacy/base.docx \
  --left torture-tests/fixtures/01-parallel-tax-privacy/tax.docx \
  --right torture-tests/fixtures/01-parallel-tax-privacy/privacy.docx \
  --out merged.docx \
  --left-author "Tax Counsel" \
  --right-author "Privacy Counsel"
pnpm redlinegit -- check --rules torture-tests/playbook.yaml torture-tests/fixtures/08-playbook/clean.docx
pnpm redlinegit -- init
pnpm redlinegit -- commit -m "baseline" torture-tests/fixtures/01-parallel-tax-privacy/base.docx
pnpm redlinegit -- log
pnpm redlinegit -- mcp
```

`pnpm build` emits `packages/cli/dist/index.js`. After that, `pnpm exec redlinegit` runs the same CLI.

Library entry point: `@redlinegit/core`. MCP server: `@redlinegit/mcp` (`serveStdio`).

## Tests

Synthetic contracts only. `torture-tests/generate.ts` builds every fixture in code. There are no client documents in this repo.

```bash
pnpm test
pnpm run typecheck
pnpm run license-check
pnpm run word-gate   # .NET 8 SDK and LibreOffice
pnpm run bench:02
```

`word-gate` validates merged `.docx` files with the Open XML SDK and round-trips them through LibreOffice headless. It writes `torture-tests/out/merged/*.docx` for a human to open in Microsoft Word. That proxy is not Word. See `evaluate.md`.

## Layout

- `packages/core` — AST, DOCX and PDF parsers, alignment, semantic diff, playbook lint, three-way OOXML merge, `.docgit` store
- `packages/cli` — `init`, `commit`, `log`, `blame`, `diff`, `merge`, `check`, `mcp`
- `packages/mcp` — stdio tools `doc_semantic_diff`, `doc_three_way_merge`, `doc_resolve_conflict`, `doc_lint_playbook`, `doc_clause_blame`
- `torture-tests` — fixture generator and end-to-end cases
- `tools/ooxml-validate` — Open XML SDK console validator
