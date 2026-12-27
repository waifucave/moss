// The language chooser: a dialog with a search box over every language, each named in itself and in
// the language the app shows now, the current one checked. A pick goes to the host, which loads the
// strings (spec §5.5, "Translations").
import { useEffect, useRef, useState } from "react";
import { WindowOver } from "@waifucave/moss-plugin-sdk/window-over";
import { IconCheck, IconSearch } from "./icons";
import { S } from "./strings";
import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
import type { Language, LanguageChooserProps } from "./types";

/** The languages Settings offers: English, built in, and every installed pack's. */
const LANGUAGE_NAMES: Record<string, { native: string; name: string }> = {
  en: { native: "English", name: "English" },
  "en-US": { native: "English (United States)", name: "English (United States)" },
  de: { native: "Deutsch", name: "German" },
  es: { native: "Español", name: "Spanish" },
  fr: { native: "Français", name: "French" },
  ja: { native: "日本語", name: "Japanese" },
  "pt-BR": { native: "Português (Brasil)", name: "Portuguese (Brazil)" },
};
export function languageOf(id: string): Language {
  const known = LANGUAGE_NAMES[id];
  const display = (locale: string, fallback: string) => {
    try {
      return new Intl.DisplayNames(locale, { type: "language", languageDisplay: "standard" }).of(id) ?? fallback;
    } catch {
      return fallback;
    }
  };
  return {
    id,
    native: known?.native ?? display(id, id),
    name: windowLanguage().split("-")[0] === "en" && known ? known.name : display(windowLanguage(), known?.name ?? id),
  };
}

export function LanguageChooser({ languages, current, onPick, onClose }: LanguageChooserProps) {
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => search.current?.focus(), []);
  const q = query.trim().toLowerCase();
  const shown = q.length === 0 ? languages : languages.filter((l) => l.native.toLowerCase().includes(q) || l.name.toLowerCase().includes(q) || l.id.toLowerCase() === q);
  return (
    <WindowOver className="cl-languages" title={S.chooseLanguage} closeLabel={S.closeLanguages} onClose={onClose} width={720} height={530}>
      <label className="cl-settings__search cl-languages__search">
        <IconSearch />
        <input ref={search} className="cl-settings__search-input" type="search" placeholder={S.searchLanguages} aria-label={S.searchLanguages} value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      <div className="cl-languages__grid" role="radiogroup" aria-label={S.chooseLanguage}>
        {shown.map((l) => (
          <button key={l.id} type="button" role="radio" aria-checked={l.id === current} className="cl-languages__option" lang={l.id} onClick={() => onPick(l.id)}>
            <span className="cl-languages__native">{l.native}</span>
            <span className="cl-languages__name" lang="">
              {l.name}
            </span>
            {l.id === current && (
              <span className="cl-languages__check">
                <IconCheck />
              </span>
            )}
          </button>
        ))}
        {shown.length === 0 && <p className="cl-settings__note">{S.noLanguage}</p>}
      </div>
    </WindowOver>
  );
}
