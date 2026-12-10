# Review a vendor MSA in about a minute

A synthetic MSA and the counterparty's return. Open this folder in Claude Code. `.mcp.json` registers two servers:

| Server | How it runs | Use it when |
| --- | --- | --- |
| `mergeclause` | `https://mcp.mergeclause.com/mcp` | You have an `mc_live_` key or you want OAuth. Tools take base64, not paths. |
| `mergeclause-local` | `npx -y mergeclause-mcp` | The `.docx` files are on disk. Tools take paths. |

Replace `mc_live_REPLACE_ME` in `.mcp.json` with a key from [mergeclause.com](https://mergeclause.com). A lost or rotated key is handled at [mergeclause.com/manage](https://mergeclause.com/manage). The free hosted plan is 50 calls per UTC month. $19/month is 1,000 calls.

`npx -y mergeclause-mcp` works once `mergeclause-mcp` is on npm. Until that publish, from a checkout of this repository, point the local server at `node packages/mcp/dist/bin.js` after `pnpm build`.

## 60 seconds

1. Open this folder in Claude Code so it reads `.mcp.json`.
2. Paste this prompt:

```text
Use the mergeclause-local tools. Semantically diff vendor-msa.docx against vendor-msa-return.docx. Then lint both files with playbook.yaml. Quote the tags and the playbook lines.
```

3. Read the answer against the CLI output below. The liability clause drops `not` and moves from twelve (12) months to thirty-six (36) months. Governing law moves from Delaware to New York. The playbook passes on the original and fails on the return.

`SKILL.md` is the same instruction in the repository's skill format.

## What the CLI prints

Recorded from `pnpm exec mergeclause` in this repository on 2026-12-10.

```text
semantic diff  examples/claude-contract-review-starter/vendor-msa.docx  ->  examples/claude-contract-review-starter/vendor-msa-return.docx
2 legal change(s), 0 suppressed

3  [SILENT_EDIT, NUMERIC_MUTATION, NEGATION_FLIP]
  - 3. Liability. The total aggregate liability of Vendor shall not exceed the fees paid in the twelve (12) months preceding the claim.
  + 3. Liability. The total aggregate liability of Vendor shall exceed the fees paid in the thirty-six (36) months preceding the claim.

6  [SILENT_EDIT]
  - 6. Governing law. This agreement is governed by the State of Delaware.
  + 6. Governing law. This agreement is governed by the State of New York.
```

`vendor-msa.docx` with `playbook.yaml` prints `playbook check passed` and exits 0.

`vendor-msa-return.docx` exits 1:

```text
governing-law  6  must contain "State of Delaware"
liability-months  3  36 months exceeds cap 12
```

## Files

| File | What it is |
| --- | --- |
| `vendor-msa.docx` | Six-clause vendor MSA. Liability is capped at twelve (12) months. Governing law is Delaware. |
| `vendor-msa-return.docx` | The same paper with two silent edits: the cap and the negation in liability, and Delaware changed to New York. |
| `playbook.yaml` | Delaware is locked. Liability may not exceed 12 months. |
| `.mcp.json` | Hosted MCP and local `npx mergeclause-mcp`. |
| `SKILL.md` | Which tool to call, and how to read the tags. |

The clauses were written for this starter. They are not the Common Paper agreement in `torture-tests/09-real-world-msa/`.
