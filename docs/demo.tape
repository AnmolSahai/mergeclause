Output docs/demo.gif
Set Shell bash
Set FontFamily "JetBrains Mono"
Set FontSize 13
Set Width 1480
Set Height 292
Set Padding 10
Set Theme "Catppuccin Mocha"
Set TypingSpeed 1ms
Set Framerate 10

Hide
Type "mkdir -p /tmp/mc-demo && cd torture-tests/fixtures/07-overlap-conflict && export PS1='$ ' && clear" Enter
Type `pnpm exec mergeclause merge --base base.docx --left left.docx --right right.docx --out /tmp/m.docx --left-author "Tax Counsel" --right-author "Privacy Counsel"; echo exit:$?`
Show
Sleep 1500ms
Enter
Sleep 3s
Type `cd ../02-sneaky-pdf-return && pnpm exec mergeclause diff msa.docx return.pdf --semantic; echo exit:$?` Enter
Sleep 8s
