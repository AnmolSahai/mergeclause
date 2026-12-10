# mergeclause

Command-line client for [mergeclause](https://github.com/AnmolSahai/mergeclause).

```bash
npx mergeclause diff contract.docx return.pdf --semantic
npx mergeclause merge --base base.docx --left left.docx --right right.docx --out merged.docx
npx mergeclause text redline.docx --accepted
npx mergeclause revisions redline.docx --json
npx mergeclause accept redline.docx --out accepted.docx
npx mergeclause reject redline.docx --out rejected.docx --author "Tax Counsel"
npx mergeclause trace --base base.docx --left left.docx --right right.docx --merged merged.docx
npx mergeclause check --rules playbook.yaml contract.docx
npx mergeclause license
```

The bin is `mergeclause`. `mergeclause mcp` starts the stdio server. `mergeclause license` reports a Community or commercial key and does not change the other commands. A Community key (`plan` `community`) prints `Community license:` and the organization. `mergeclause license --online` is the only network call.
