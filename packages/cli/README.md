# mergeclause

Command-line client for [mergeclause](https://github.com/AnmolSahai/mergeclause).

```bash
npx mergeclause diff contract.docx return.pdf --semantic
npx mergeclause merge --base base.docx --left left.docx --right right.docx --out merged.docx
npx mergeclause check --rules playbook.yaml contract.docx
npx mergeclause license
```

The bin is `mergeclause`. `mergeclause mcp` starts the stdio server. `mergeclause license` reports a commercial key and does not change the other commands. `mergeclause license --online` is the only network call.
