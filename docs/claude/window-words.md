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

## Checking a change

Run `test/window-words.test.ts` in `apps/desktop` for missing translations,
placeholder mismatches and hard-coded text in controls. Check the same
open page after a language change using the two apps' window language tests.
For pictures on a runner, select the `window-languages` scene of the full
window probe. It switches through the chooser and checks the account menu,
session and Appearance page, including a narrow pass.

## Phones

The desktop choice belongs to the environment. The phone apps need their own
choice and a live refresh of the current screen in MossPhoneKit and Android
shared. Use native resources, the same glossary and the system formatters
for counts, dates and lists. Keep command text, messages and names intact.
Use only built-in translations for approval labels after verifying the
original card. Leave the content being signed and the answer IDs unchanged.
Check both products on each system with large text and a narrow screen.
