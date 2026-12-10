# Changelog

## Unreleased

- `mergeclause text --accepted` and `--rejected` print a redline as accepted or rejected text. `revisions --json` lists author, date, type, and location. `accept` and `reject` write a new file, for every author or one `--author`. `trace` reports accepted text that did not come from base, left, or right.
- The same five operations are MCP tools: `doc_read_text`, `doc_list_revisions`, `doc_accept_revisions`, `doc_reject_revisions`, and `doc_trace_merge`.
- Same-sentence overlaps stay conflicts. Existing revisions, tabs, breaks, fields, images, tables, numbering, and CJK edits are preserved instead of being flattened or spliced into text neither side wrote.
