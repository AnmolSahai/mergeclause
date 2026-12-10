---
name: mergeclause-contract-review
description: Review the sample vendor MSA in this folder with mergeclause. Use when diffing vendor-msa.docx against vendor-msa-return.docx or linting either file with playbook.yaml.
---

# mergeclause contract review

This folder is a sample. The contracts are synthetic. They are not a customer's paper.

Use `mergeclause-local` when the `.docx` files are on disk. Its tools take file paths. Use the hosted `mergeclause` server when the only connection is `https://mcp.mergeclause.com/mcp`. That server takes base64 bytes and file names, not paths. The Free plan may store documents. The Hosted plan ($19/month) has no data storage.

## When to use which tool

- Semantic diff of `vendor-msa.docx` and `vendor-msa-return.docx`: local `doc_semantic_diff` with `leftPath` and `rightPath`.
- Playbook lint: local `doc_lint_playbook` with `docPath` and `rulesPath` set to `playbook.yaml`.
- Hosted equivalents: `doc_semantic_diff` with `leftBase64`, `leftName`, `rightBase64`, `rightName`, and `doc_lint_playbook` with `docBase64`, `docName`, and `rulesYaml`.
- A three-way merge is not in this pair. The pair is one paper and one return.

## How to read the result

On this pair the liability clause is `SILENT_EDIT`, `NUMERIC_MUTATION`, and `NEGATION_FLIP`: `not` is gone, and twelve (12) months becomes thirty-six (36) months. Governing law is `SILENT_EDIT`: Delaware becomes New York.

`playbook.yaml` passes on `vendor-msa.docx`. On `vendor-msa-return.docx` it exits 1: governing law must contain `State of Delaware`, and 36 months exceeds the cap of 12.

Exit codes: `0` pass, `1` playbook violation, `2` unresolved merge conflict. This review does not merge, so `2` does not come up.
