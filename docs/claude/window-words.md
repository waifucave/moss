# Words in the desktop apps

| English | Japanese |
|---|---|
| environment | 環境 |
| session | セッション |
| bot | ボット |
| routine | ルーチン |
| level / approval level | レベル / 承認レベル |
| card | カード |
| connector | コネクタ |

Use the same words in both apps. Keep names, paths, key combinations and
commands as written. A message, tool description or instruction sent to an
agent is separate from the label on a control.

The chooser lists English (including the US setting) and the languages of
installed tables. Japanese ships with the apps. The names in the gallery
illustrate a longer list. They do not install language packs.

Each child of `moss` declares its tables under `contributes.locales`.
Use complete sentences with named placeholders. For counts use `count`
and the language's plural forms. Japanese uses only `other`. Keep the
English table beside the component so it also works outside a layer.
The host resolves packs and regional fallbacks. Only built-in or trusted
tables may supply the words of sealed cards and plugin approvals.
