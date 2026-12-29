// The language an editor inside a panel (the Craft editors, Mochi Maker) speaks: MOSS's, whatever the browser's is. An editor takes it once, from its canvas's `lang`, when it starts
// (a build that doesn't know it follows the browser), so a language chosen in MOSS while it is open waits for its next start: a line says
// so, and nothing that is open is reloaded for it.
import { createElement, useState, type CSSProperties, type ReactElement } from "react";
import { useWindowLanguage } from "./index";
import { kitText } from "./kit-text";
import { windowLanguage } from "./strings";

export function editorLanguage(): string {
  const lang = windowLanguage();
  return /^ja(-|$)/i.test(lang) ? "ja-JP" : /^en$/i.test(lang) ? "en-US" : lang;
}

/** The line while an editor that started in `started` speaks another language than MOSS does now. */
export function EditorLanguageNote({ started, className, quiet, style }: { started: string | undefined; className?: string; quiet?: string; style?: CSSProperties }): ReactElement | null {
  useWindowLanguage();
  const now = editorLanguage();
  const [known, know] = useState<string | undefined>(undefined);
  if (started === undefined || started === "" || started === now || known === now) return null;
  return createElement("div", { ...(className === undefined ? {} : { className }), ...(style === undefined ? {} : { style }), role: "status", "data-editor-language": started },
    createElement("span", null, kitText("moss.kit.editor.languageLater")),
    createElement("button", { type: "button", ...(quiet === undefined ? {} : { className: quiet }), onClick: () => know(now) }, kitText("moss.kit.editor.ok")));
}
