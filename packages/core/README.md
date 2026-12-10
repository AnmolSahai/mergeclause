# mergeclause-core

Parser, semantic diff, playbook lint, three-way OOXML merge, and `.mergeclause` history for [mergeclause](https://github.com/AnmolSahai/mergeclause).

Same-sentence edits that differ are a conflict. The base sentence is kept and commented. Different sentences in one paragraph merge. `plainDocumentText`, `listRevisionReport`, `writeRevisedCopy`, and `traceFiles` read or apply a redline.

```bash
npm install mergeclause-core
```

`licenseStatus()` reports a Community or commercial license offline. It does not gate parsing, diff, merge, or lint. `licenseStatus({ online: true })` is the opt-in status request. `plan` `community` is the Community license. Any other plan string stays licensed under the existing label.
