<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/wordmark-dark.svg">
    <img alt="mergeclause" src="assets/wordmark-light.svg" width="280">
  </picture>
</p>

<p align="center">
  Headless version control for Word and PDF contracts.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/mergeclause"><img alt="npm version" src="https://img.shields.io/npm/v/mergeclause?color=0e6b56"></a>
  <a href="LICENSE"><img alt="License AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-0e6b56"></a>
  <a href="https://github.com/AnmolSahai/mergeclause/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/AnmolSahai/mergeclause/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://mcp.mergeclause.com/mcp"><img alt="Hosted MCP" src="https://img.shields.io/badge/MCP-hosted-0e6b56"></a>
</p>

<p align="center">
  <img alt="Terminal recording. A three-way merge prints Conflict 1: 2. Liability (path 2) and exits 2. A semantic diff then tags SILENT_EDIT, NUMERIC_MUTATION, and NEGATION_FLIP." src="docs/demo.gif" width="880">
</p>

<p align="center">
  <a href="https://mergeclause.com">mergeclause.com</a>
  ·
  <a href="examples/claude-contract-review-starter/">Claude starter</a>
  ·
  <a href="docs/reference.md">Reference</a>
</p>

## Why

- Two reviewers edit the same Word file. Edits that do not overlap become native tracked changes under each author. The clause they both touch stays base text, with one margin comment.
- A PDF with the redlines stripped is still a legal diff. Changes are tagged `SILENT_EDIT`, `NUMERIC_MUTATION`, `NEGATION_FLIP`, `DEFINED_TERM_DRIFT`, or `BROKEN_CROSS_REF`. Formatting and renumbering are not reported.
- A YAML playbook exits 0 or 1. The same file and the same rules produce the same violations.
- Clause history lives in `.mergeclause`. `init`, `commit`, `log`, and `blame` record which commit introduced the current text of each clause.

## Features

| | What you get |
| --- | --- |
| Merge | `mergeclause merge` writes `w:ins` / `w:del` into a copy of the base `.docx`. Same-sentence overlaps stay a conflict. Different sentences in one paragraph merge. |
| Semantic diff | `mergeclause diff --semantic` compares `.docx` and PDF and drops formatting noise. |
| Conflict resolve | An overlap stays base text and exits 2. The comment starts `Conflict 1: both sides edited 2. Liability.` The CLI prints `Conflict 1: 2. Liability (path 2)`. `doc_resolve_conflict` re-runs that merge as `left`, `right`, or `base`. |
| Redline text | `mergeclause text --accepted` or `--rejected` prints the document as if every revision were accepted or rejected. The MCP tool is `doc_read_text`. |
| Revisions | `mergeclause revisions --json` lists author, date, type, and location. `accept` and `reject` take required `--out` and optional `--author`. The MCP tools are `doc_list_revisions`, `doc_accept_revisions`, and `doc_reject_revisions`. |
| Trace | `mergeclause trace --base --left --right --merged` reports accepted text that did not come from base, left, or right. The MCP tool is `doc_trace_merge`. |
| Playbook lint | `mergeclause check --rules playbook.yaml` exits 0 or 1. |
| MCP | Local `mergeclause-mcp`, or the hosted server at `https://mcp.mergeclause.com/mcp`. |

## Quickstart

`diff` exits 0. A playbook failure exits 1. A merge with conflicts exits 2.

```bash
npx mergeclause diff contract.docx return.pdf --semantic
npx mergeclause merge --base base.docx --left left.docx --right right.docx --out merged.docx
npx mergeclause check --rules playbook.yaml contract.docx
```

`mergeclause`, `mergeclause-mcp`, and `mergeclause-core` publish to npm on launch day. Until that publish, the same CLI from this checkout is `pnpm exec mergeclause`.

## Microsoft Word

<!-- WORD-SCREENSHOT-PLACEHOLDER
Replace this section with one real Microsoft Word screenshot of a merged .docx:
tracked changes from both authors, and the margin comment on the overlapping clause.
Do not commit a mock, a diagram, a LibreOffice crop, or any generated image in this slot.
The screenshot is coming separately. Microsoft Word has not opened these files.
-->

| | |
| --- | --- |
| **Placeholder** | A Microsoft Word screenshot. It is not in the repository yet. |
| What it will show | A merged `.docx` opened in Microsoft Word: tracked changes from both authors, and the margin comment on the overlapping clause. |
| What not to put here | A drawing, a LibreOffice export, or a crop of `assets/merged-tracked-changes.png`. That PNG is a LibreOffice crop. It is described in the [reference](docs/reference.md). |

## Hosted MCP

Nothing to install. The endpoint is `https://mcp.mergeclause.com/mcp`.

| Plan | Price | Tool calls per UTC month |
| --- | --- | --- |
| Free | $0 | 50 |
| Hosted | $19/month | 1,000 |

Tools: `usage`, `doc_semantic_diff`, `doc_three_way_merge`, `doc_resolve_conflict`, `doc_lint_playbook`.

The local stdio server is `npx mergeclause mcp`. Its tools are `doc_semantic_diff`, `doc_three_way_merge`, `doc_resolve_conflict`, `doc_lint_playbook`, `doc_clause_blame`, `doc_read_text`, `doc_list_revisions`, `doc_accept_revisions`, `doc_reject_revisions`, `doc_trace_merge`, and `license_status`.

Auth is an `Authorization: Bearer mc_live_...` key, or OAuth. A lost or rotated key is handled at [mergeclause.com/manage](https://mergeclause.com/manage). Client setup is in [docs/hosted-mcp.md](docs/hosted-mcp.md). The server does not store contracts. Document bytes are read for the request and then discarded.

```json
{
  "mcpServers": {
    "mergeclause": {
      "type": "http",
      "url": "https://mcp.mergeclause.com/mcp",
      "headers": {
        "Authorization": "Bearer mc_live_..."
      }
    }
  }
}
```

## License and pricing

The check never blocks or changes a command. No key is normal AGPL use.

| License | Price | Who |
| --- | --- | --- |
| [AGPLv3](LICENSE) | Free | Open source. Comply with the AGPL. |
| [Community](COMMUNITY_LICENSE.md) | Free | Under $1M annual gross revenue, 5 or fewer developers, not a government entity, and not more than $3M raised. Exactly $3M still qualifies. Get a key at [mergeclause.com](https://mergeclause.com). |
| [Commercial](COMMERCIAL_LICENSE.md) | [$499/month](https://buy.stripe.com/6oUeVd08GfKScUL16n0gw03) or [$4,990/year](https://buy.stripe.com/dRm3cv9Jg56e5sjg1h0gw04) | Everyone else who wants those commercial rights. No time-limited free trial. Questions: [hello@mergeclause.com](mailto:hello@mergeclause.com). |

<details>
<summary>From a checkout, before npm publish</summary>

Node.js 22 or newer, and pnpm 10.33.4.

```bash
git clone https://github.com/AnmolSahai/mergeclause.git
cd mergeclause
pnpm install
pnpm build
pnpm generate-fixtures
pnpm exec mergeclause diff \
  torture-tests/fixtures/02-sneaky-pdf-return/msa.docx \
  torture-tests/fixtures/02-sneaky-pdf-return/return.pdf \
  --semantic
```

The same three commands, Docker, Cloudflare, the torture cases, and the license-key format are in [docs/reference.md](docs/reference.md).

</details>

<details>
<summary>Layout</summary>

- `packages/core` (`mergeclause-core`) parses `.docx` and PDF, diffs, lints, merges, and stores `.mergeclause`.
- `packages/cli` (`mergeclause`) is the CLI, including `mcp`.
- `packages/mcp` (`mergeclause-mcp`) is the stdio and HTTP server.
- `deploy/cloudflare` is the self-host Worker and the hosted MCP server.
- `examples/claude-contract-review-starter` reviews a sample MSA in about a minute.
- `torture-tests/09-real-world-msa` is the Common Paper Cloud Service Agreement (CC BY 4.0) and the two-person Word edit script.

</details>

## Security

Report a vulnerability in private: [SECURITY.md](SECURITY.md). If that form is unavailable, email [hello@mergeclause.com](mailto:hello@mergeclause.com) and say that it is a security report.
