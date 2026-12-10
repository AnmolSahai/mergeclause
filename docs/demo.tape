Output docs/demo.gif
Set Shell bash
Set FontFamily "JetBrains Mono"
Set FontSize 13
Set Width 1400
Set Height 420
Set Padding 16
Set Theme "Catppuccin Mocha"
Set TypingSpeed 8ms
Set Framerate 10

Hide
Type "export PS1='$ '" Enter
Type "mkdir -p /tmp/mc-demo && clear" Enter
Show

Type `pnpm exec mergeclause merge --base torture-tests/fixtures/07-overlap-conflict/base.docx --left torture-tests/fixtures/07-overlap-conflict/left.docx --right torture-tests/fixtures/07-overlap-conflict/right.docx --out /tmp/mc-demo/merged.docx --conflicts /tmp/mc-demo/conflicts.json --left-author "Tax Counsel" --right-author "Privacy Counsel"; echo exit:$?` Enter
Sleep 3500ms

Type `pnpm exec mergeclause diff torture-tests/fixtures/02-sneaky-pdf-return/msa.docx torture-tests/fixtures/02-sneaky-pdf-return/return.pdf --semantic; echo exit:$?` Enter
Sleep 22s
