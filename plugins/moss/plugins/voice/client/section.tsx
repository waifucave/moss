// The Voice section of Settings (`settings.section`), filled by MOSS Voice: whether replies are spoken at all ("Speak
// replies", this plugin's own `speakReplies`). Which voice speaks
// isn't kept here: its own point `moss.voice.modes` takes one filler at a time (P4), and Settings draws its picker (titled "Voice")
// and tells the user when the one they picked stops. Then who writes down what the person says to his bots and coding sessions (or why nobody can), in
// which language, and the voice they answer in. A choice shows only where there is one.
import { HelpMark, MossIcon, useOpen, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { Fragment, useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { S } from "./strings";

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 300);

/** The languages offered, by their own names; any other is a word away in the plugin's `language` setting. */
const LANGUAGES = ["ar", "de", "en", "es", "fr", "it", "ja", "ko", "nl", "pl", "pt", "ru", "sv", "tr", "uk", "zh"];
function nameOf(language: string): string {
  try {
    const name = new Intl.DisplayNames([language], { type: "language" }).of(language) ?? language;
    return name.charAt(0).toLocaleUpperCase(language) + name.slice(1);
  } catch {
    return language;
  }
}

export interface Listener { id: string; name: string; ready: boolean; why?: string; needs?: "key" | "new-key"; chosen?: true; unsaid?: true; languages?: string[]; about?: string; price?: string; used?: true }
interface Speakers { now?: string; choices: { id: string; name: string }[] }

function One({ label, help, choices, now, onPick }: { label: string; help: string; choices: readonly { id: string; name: string }[]; now: string | undefined; onPick: (id: string) => void }) {
  const id = useId();
  return (
    <div className="cl-settings__row" role="group" aria-labelledby={id}>
      <div className="cl-settings__text"><span className="cl-settings__label" id={id}>{label}<HelpMark text={help} /></span></div>
      <div className="cl-settings__control">
        <div className="cl-settings__three" role="radiogroup" aria-label={label}>
          {choices.map((c) => <button key={c.id} type="button" role="radio" aria-checked={c.id === now} className="cl-settings__three-option" onClick={() => onPick(c.id)}>{c.name}</button>)}
        </div>
      </div>
    </div>
  );
}

/** One that doesn't say whether it is set up can be picked, and is used once it is. */
const pickable = (l: Listener): boolean => l.ready || l.unsaid === true;

/** Who writes it down, one a line, all he could have: the name, its own sentence behind a question mark, and what it costs. One that can't now stands there grey: a
 *  press on one that waits for his key alone takes the key (`onKey`; `entering` is where it is typed, when that is here), on any other it says why. */
function Listeners({ note, choices, now, onPick, onKey, entering }: { note: string | undefined; choices: readonly Listener[]; now: string | undefined; onPick: (id: string) => void; onKey: ((l: Listener) => void) | undefined; entering: Entering | undefined }) {
  const id = useId();
  const [asked, setAsked] = useState<string | undefined>(undefined);
  return (
    <div className="cl-settings__row cl-settings__row--stacked" role="group" aria-labelledby={id}>
      <div className="cl-settings__text">
        <span className="cl-settings__label" id={id}>{S.listens}<HelpMark text={S.listensDetail} /></span>
        <span className="cl-settings__detail">{S.listensGoes}</span>
      </div>
      <div className="cl-voice-choices" role="radiogroup" aria-label={S.listens}>
        {choices.map((c) => {
          const off = !pickable(c);
          const key = off && c.needs !== undefined && onKey !== undefined;
          const said = off && !key && asked === c.id;
          return (
            <Fragment key={c.id}>
              <div className="cl-voice-choice">
                {off
                  ? <button type="button" data-off className="cl-voice-choice__pick" aria-describedby={c.price !== undefined ? `${id}-${c.id}` : undefined} aria-expanded={key ? undefined : said} onClick={() => { if (key) onKey(c); else setAsked(said ? undefined : c.id); }}>{c.name}{key && <span className="cl-voice-choice__does">{S.listensKey}</span>}</button>
                  : <button type="button" role="radio" aria-checked={c.id === now} aria-describedby={c.price !== undefined ? `${id}-${c.id}` : undefined} className="cl-voice-choice__pick" onClick={() => onPick(c.id)}>{c.name}</button>}
                {c.about !== undefined && <span className="cl-voice-choice__help"><HelpMark text={c.about} label={S.listensAbout(c.name)} /></span>}
                <span className="cl-voice-choice__price cl-settings__detail" id={`${id}-${c.id}`}>{c.price}</span>
                <span className="cl-voice-choice__check">{c.id === now ? <MossIcon name="check" size={16} /> : key ? <MossIcon name="key" size={16} /> : null}</span>
              </div>
              {said && <p className="cl-voice-choice__why cl-settings__detail" role="note">{whyNot(c)}</p>}
              {entering?.id === c.id && <div className="cl-voice-choice__key">{entering.field}</div>}
            </Fragment>
          );
        })}
      </div>
      {note !== undefined && <span className="cl-settings__detail">{note}</span>}
    </div>
  );
}

/** Why this one can't, in one sentence. */
export const whyNot = (l: Pick<Listener, "name" | "why">): string => S.listensNot(l);

/** Where the key of one of them is typed, under its line. */
export interface Entering { id: string; field: ReactNode }

/** Who writes down what is said, as the row both apps show (MOSS's own Settings page draws it too, apps/moss): the list, or one line where there is nothing to pick. */
export function WhoListens({ listeners, onPick, onKey, entering }: { listeners: readonly Listener[]; onPick: (id: string) => void; onKey?: (l: Listener) => void; entering?: Entering }) {
  const id = useId();
  const used = listeners.find((l) => l.used === true);
  const offered = listeners.filter(pickable);
  // His own pick can't now: it is said unasked, as another writes it down meanwhile, or nobody does.
  const lost = listeners.find((l) => l.chosen === true && !pickable(l));
  const note = lost !== undefined ? whyNot(lost) : used !== undefined ? undefined : listeners.length === 0 ? S.listensNobody : S.listensPick;
  if (listeners.length >= 2 || (offered.length === 1 && used === undefined)) return <Listeners note={note} choices={listeners} now={used?.id} onPick={onPick} onKey={onKey} entering={entering} />;
  // One alone that can't: there is nothing to press, so it says why at once.
  const line = used?.about ?? (listeners[0] !== undefined && !pickable(listeners[0]) ? whyNot(listeners[0]) : note);
  return (
    <div className="cl-settings__row" role="group" aria-labelledby={id}>
      <div className="cl-settings__text">
        <span className="cl-settings__label" id={id}>{S.listens}<HelpMark text={S.listensDetail} /></span>
        {line !== undefined && <span className="cl-settings__detail">{line}</span>}
      </div>
      {used !== undefined && <div className="cl-settings__control"><span className="cl-settings__detail">{used.name}</span></div>}
    </div>
  );
}

/** How often the page asks whether the key is there while it is being given in the app's own dialog, and for how long. */
const KEY_ASK_MS = 1_500;
const KEY_WAIT_MS = 10 * 60_000;

function CodingRows() {
  const api = usePluginApi();
  const id = useId();
  const open = useOpen();
  /** Counts the presses on one that waits for his key: the page looks whether it is there while he gives it. */
  const [giving, setGiving] = useState(0);
  const [listeners, setListeners] = useState<Listener[] | undefined>(undefined);
  const [speakers, setSpeakers] = useState<Speakers | undefined>(undefined);
  const [language, setLanguage] = useState("");
  const load = useCallback(() => {
    void Promise.resolve(api.host.call<Listener[]>("listeners")).then((l) => { if (Array.isArray(l)) setListeners(l); }, () => undefined);
    void Promise.resolve(api.host.call<Speakers>("speakers")).then((s) => { if (Array.isArray(s?.choices)) setSpeakers(s); }, () => undefined);
    void api.settings.get<string>("language").then((l) => setLanguage(typeof l === "string" ? l : ""), () => undefined);
  }, [api]);
  useEffect(() => {
    const off = [api.settings.watch(null, load), api.points.watch("moss.voice.providers", load)];
    load();
    return () => { for (const o of off) void Promise.resolve(o).then((f) => (typeof f === "function" ? f() : undefined), () => undefined); };
  }, [api, load]);
  useEffect(() => {
    if (giving === 0) return;
    const began = Date.now();
    let asking = false;
    const look = setInterval(() => {
      if (asking) return;
      asking = true;
      void Promise.resolve(api.host.call<boolean>("waitsForKey")).catch(() => false).then((waits) => {
        asking = false;
        if (waits === true && Date.now() - began < KEY_WAIT_MS) return;
        clearInterval(look);
        load();
      });
    }, KEY_ASK_MS);
    return () => clearInterval(look);
  }, [api, giving, load]);
  if (listeners === undefined) return null;
  // The app's own key dialog opens over this page, for that provider's key.
  const giveKey = (l: Listener) => {
    void Promise.resolve(api.host.call<{ ok: boolean }>("pickWithKey", { id: l.id })).then(() => open({ kind: "settings", section: "key", item: `${l.id.slice(0, l.id.indexOf("#"))} ${Date.now()}` })).then(() => setGiving((n) => n + 1), () => undefined);
  };
  const set = (key: string, value: string) => void Promise.resolve(api.settings.set(key, value)).then(load, load);
  const used = listeners.find((l) => l.used === true);
  // The languages it says it writes down, else the usual ones.
  const languages = used?.languages ?? LANGUAGES;
  return (
    <>
      <WhoListens listeners={listeners} onPick={(v) => set("listener", v)} onKey={giveKey} />
      {(used !== undefined || language !== "") && (
        <div className="cl-settings__row">
          <label className="cl-settings__text" htmlFor={`${id}-language`}><span className="cl-settings__label">{S.language}<HelpMark text={S.languageDetail} /></span></label>
          <div className="cl-settings__control">
            <select id={`${id}-language`} className="cl-voice-language" value={language} onChange={(e) => { setLanguage(e.target.value); set("language", e.target.value); }}>
              <option value="">{S.languageOwn}</option>
              {[...new Set([...languages, ...(language !== "" ? [language] : [])])].map((l) => <option key={l} value={l}>{nameOf(l)}</option>)}
            </select>
          </div>
        </div>
      )}
      {speakers !== undefined && speakers.choices.length >= 2 && <One label={S.answers} help={S.answersDetail} choices={speakers.choices} now={speakers.now} onPick={(v) => set("speaker", v)} />}
    </>
  );
}

export function VoiceSection() {
  const api = usePluginApi();
  const speakId = useId();
  const [speak, setSpeak] = useState<boolean | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      setSpeak((await api.settings.get<boolean>("speakReplies")) !== false);
      setError(undefined);
    } catch (err) {
      setSpeak(true);
      setError(reasonOf(err));
    }
  }, [api]);

  useEffect(() => {
    // Subscribe first, then read (a change between the read's answer and the subscription taking effect would be lost).
    const off = api.settings.watch("speakReplies", () => void load());
    void load();
    return off;
  }, [api, load]);

  const toggleSpeak = async () => {
    const next = !speak;
    setSpeak(next);
    try {
      await api.settings.set("speakReplies", next);
    } catch (err) {
      setSpeak(!next);
      setError(S.failed(reasonOf(err)));
    }
  };

  if (speak === undefined) return null;
  return (
    <>
      <div className="cl-settings__row" role="group" aria-labelledby={speakId}>
        <div className="cl-settings__text">
          <span className="cl-settings__label" id={speakId}>{S.speak}<HelpMark text={S.speakDetail} /></span>
        </div>
        <div className="cl-settings__control">
          <button type="button" role="switch" aria-checked={speak} aria-label={S.speak} className="cl-settings__switch" onClick={() => void toggleSpeak()}>
            <span className="cl-settings__knob" />
          </button>
        </div>
      </div>
      <CodingRows />
      {error !== undefined && <p className="cl-settings__note" role="alert">{error}</p>}
    </>
  );
}
