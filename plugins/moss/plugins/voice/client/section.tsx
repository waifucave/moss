// The Voice section of Settings (`settings.section`), filled by MOSS Voice: whether replies are spoken at all ("Speak
// replies", this plugin's own `speakReplies`). Which voice speaks
// isn't kept here: its own point `moss.voice.modes` takes one filler at a time (P4), and Settings draws its picker (titled "Voice")
// and tells the user when the one they picked stops. Then who writes down what the person says to his bots and coding sessions (or why nobody can), in
// which language, and the voice they answer in. A choice shows only where there is one. Last, talking with a session aloud: the engine's own switch
// (`talk.allow`, off until the person turns it on), and once it is on, who they talk through.
import { errorWords, HelpMark, MossIcon, useOpen, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { Fragment, useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { saidWords } from "@waifucave/moss-plugin-sdk/ui";
import { LanguageRow, type Language } from "./language";
import { S } from "./strings";
import { useTalkSwitch } from "./talk-switch";

const reasonOf = (err: unknown): string => (errorWords(err)).slice(0, 300);

export interface Listener { id: string; name: string; ready: boolean; why?: string; needs?: "key" | "new-key"; chosen?: true; unsaid?: true; languages?: string[]; about?: string; price?: string; used?: true }
interface Speakers { now?: string; choices: { id: string; name: string }[] }

function One({ label, help, choices, now, onPick }: { label: string; help: string; choices: readonly { id: string; name: string }[]; now: string | undefined; onPick: (id: string) => void }) {
  const id = useId();
  return (
    <div className="cl-settings__row" role="group" aria-labelledby={id}>
      <div className="cl-settings__text"><span className="cl-settings__label" id={id}>{label}<HelpMark text={help} /></span></div>
      <div className="cl-settings__control">
        <div className="cl-settings__three" role="radiogroup" aria-label={label}>
          {choices.map((c) => <button key={c.id} type="button" role="radio" aria-checked={c.id === now} className="cl-settings__three-option" onClick={() => onPick(c.id)}>{saidWords(c.name)}</button>)}
        </div>
      </div>
    </div>
  );
}

/** One that doesn't say whether it is set up can be picked, and is used once it is. */
const pickable = (l: Listener): boolean => l.ready || l.unsaid === true;

/** What a list is for: its title, what stands behind its question mark, and where what is said goes. */
interface About { label: string; help: string; goes: string }
const LISTENS: About = { get label() { return S.listens; }, get help() { return S.listensDetail; }, get goes() { return S.listensGoes; } };
const TALKS: About = { get label() { return S.talksThrough; }, get help() { return S.talksThroughDetail; }, get goes() { return S.talksGoes; } };

/** Who does it, one a line, all he could have: the name, its own sentence behind a question mark, and what it costs. One that can't now stands there grey: a
 *  press on one that waits for his key alone takes the key (`onKey`; `entering` is where it is typed, when that is here), on any other it says why. */
function Listeners({ about, note, choices, now, onPick, onKey, entering }: { about: About; note: string | undefined; choices: readonly Listener[]; now: string | undefined; onPick: (id: string) => void; onKey: ((l: Listener) => void) | undefined; entering: Entering | undefined }) {
  const id = useId();
  const [asked, setAsked] = useState<string | undefined>(undefined);
  return (
    <div className="cl-settings__row cl-settings__row--stacked" role="group" aria-labelledby={id}>
      <div className="cl-settings__text">
        <span className="cl-settings__label" id={id}>{about.label}<HelpMark text={about.help} /></span>
        <span className="cl-settings__detail">{about.goes}</span>
      </div>
      <div className="cl-voice-choices" role="radiogroup" aria-label={about.label}>
        {choices.map((c) => {
          const off = !pickable(c);
          const key = off && c.needs !== undefined && onKey !== undefined;
          const said = off && !key && asked === c.id;
          // One that can't, and not for want of a key, says why behind its question mark too: there is no sign beside it that would.
          const more = [...(off && !key ? [whyNot(c)] : []), ...(c.about !== undefined ? [saidWords(c.about)] : [])].join(" ");
          return (
            <Fragment key={c.id}>
              <div className="cl-voice-choice">
                {off
                  ? <button type="button" data-off className="cl-voice-choice__pick" aria-describedby={c.price !== undefined ? `${id}-${c.id}` : undefined} aria-expanded={key ? undefined : said} onClick={() => { if (key) onKey(c); else setAsked(said ? undefined : c.id); }}>{saidWords(c.name)}{key && <span className="cl-voice-choice__does">{S.listensKey}</span>}</button>
                  : <button type="button" role="radio" aria-checked={c.id === now} aria-describedby={c.price !== undefined ? `${id}-${c.id}` : undefined} className="cl-voice-choice__pick" onClick={() => onPick(c.id)}>{saidWords(c.name)}</button>}
                {more !== "" && <span className="cl-voice-choice__help"><HelpMark text={more} label={S.listensAbout(saidWords(c.name))} /></span>}
                <span className="cl-voice-choice__price cl-settings__detail" id={`${id}-${c.id}`}>{c.price !== undefined && saidWords(c.price)}</span>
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
  if (listeners.length >= 2 || (offered.length === 1 && used === undefined)) return <Listeners about={LISTENS} note={note} choices={listeners} now={used?.id} onPick={onPick} onKey={onKey} entering={entering} />;
  // One alone that can't: there is nothing to press, so it says why at once.
  const line = used?.about !== undefined ? saidWords(used.about) : (listeners[0] !== undefined && !pickable(listeners[0]) ? whyNot(listeners[0]) : note);
  return (
    <div className="cl-settings__row" role="group" aria-labelledby={id}>
      <div className="cl-settings__text">
        <span className="cl-settings__label" id={id}>{S.listens}<HelpMark text={S.listensDetail} /></span>
        {line !== undefined && <span className="cl-settings__detail">{line}</span>}
      </div>
      {used !== undefined && <div className="cl-settings__control"><span className="cl-settings__detail">{saidWords(used.name)}</span></div>}
    </div>
  );
}

/** Where that provider's key is entered. */
const keyOf = (l: Listener) => ({ kind: "settings", section: "key", item: `${l.id.slice(0, l.id.indexOf("#"))} ${Date.now()}` }) as const;

/** A change of these rows, and the line that says why the last one wasn't kept. */
function useKept() {
  const [why, setWhy] = useState<string | undefined>(undefined);
  const run = (change: () => unknown, then: () => void = () => undefined): void => {
    setWhy(undefined);
    // Called in the press itself: opening the key's page needs it.
    let made: Promise<unknown>;
    try { made = Promise.resolve(change()); } catch (err) { made = Promise.reject(err); }
    void made.then(then, (err: unknown) => { setWhy(S.failed(reasonOf(err))); then(); });
  };
  return { run, error: why === undefined ? null : <p className="cl-settings__note" role="alert">{why}</p> };
}

/** Talking with a session aloud: the switch, and once it is on, who with (`item` "talk": where the wave leads while nobody is set up). */
function TalkRows() {
  const api = usePluginApi();
  const open = useOpen();
  const id = useId();
  const { on, failed, turn: toggle } = useTalkSwitch();
  const [holders, setHolders] = useState<Listener[] | undefined>(undefined);
  const turn = useRef(0);
  const { error, run } = useKept();
  const load = useCallback(() => {
    const mine = ++turn.current;
    void Promise.resolve(api.host.call<Listener[]>("talkers")).then((l) => { if (mine === turn.current && Array.isArray(l)) setHolders(l); }, () => undefined);
  }, [api]);
  useEffect(() => {
    if (on !== true) return;
    const off = [api.settings.watch(null, load), api.points.watch("moss.voice.conversations", load)];
    load();
    return () => { turn.current++; for (const o of off) void Promise.resolve(o).then((f) => (typeof f === "function" ? f() : undefined), () => undefined); };
  }, [api, load, on]);
  if (on === undefined) return null;
  const used = holders?.find((h) => h.used === true), lost = holders?.find((h) => h.chosen === true && !h.ready);
  const note = holders === undefined || (used !== undefined && lost === undefined) ? undefined
    : lost !== undefined ? (lost.needs === "key" ? S.talksKey(lost.name) : whyNot(lost)) : holders.length === 0 ? S.talksNobody : !holders.some((h) => h.ready) && holders.some((h) => h.needs !== undefined) ? S.talksKeys : S.talksPick;
  return (
    <div {...(!on || holders !== undefined ? { "data-item": "talk" } : {})}>
      <div className="cl-settings__row" role="group" aria-labelledby={id}>
        <div className="cl-settings__text">
          <span className="cl-settings__label" id={id}>{S.talks}<HelpMark text={S.talksDetail} /></span>
          {failed && <span className="cl-settings__detail" role="alert">{S.talksFailed}</span>}
        </div>
        <div className="cl-settings__control">
          <button type="button" role="switch" aria-checked={on} aria-label={S.talks} className="cl-settings__switch" onClick={toggle}><span className="cl-settings__knob" /></button>
        </div>
      </div>
      {on && holders !== undefined && (
        <Listeners
          about={TALKS} note={note} choices={holders} now={used?.id} entering={undefined}
          onPick={(v) => run(() => api.settings.set("conversation", v), load)}
          onKey={(h) => run(() => Promise.all([api.host.call("talkWithKey", { id: h.id }), open(keyOf(h))]))}
        />
      )}
      {on && error}
    </div>
  );
}

function CodingRows() {
  const api = usePluginApi();
  const open = useOpen();
  const [listeners, setListeners] = useState<Listener[] | undefined>(undefined);
  const [speakers, setSpeakers] = useState<Speakers | undefined>(undefined);
  const [language, setLanguage] = useState("");
  const [languages, setLanguages] = useState<Language[] | undefined>(undefined);
  const { error, run } = useKept();
  /** The newest read counts: each provider is asked, and a slow answer may come after a later one's. */
  const turn = useRef(0);
  const load = useCallback(() => {
    const mine = ++turn.current;
    const now = (): boolean => mine === turn.current;
    void Promise.resolve(api.host.call<Listener[]>("listeners")).then((l) => { if (now() && Array.isArray(l)) setListeners(l); }, () => undefined);
    void Promise.resolve(api.host.call<Speakers>("speakers")).then((s) => { if (now() && Array.isArray(s?.choices)) setSpeakers(s); }, () => undefined);
    void Promise.resolve(api.host.call<Language[]>("languageChoices")).then((l) => { if (now() && Array.isArray(l)) setLanguages(l); }, () => undefined);
    void api.settings.get<string>("language").then((l) => { if (now()) setLanguage(typeof l === "string" ? l : ""); }, () => undefined);
  }, [api]);
  useEffect(() => {
    const off = [api.settings.watch(null, load), api.points.watch("moss.voice.providers", load)];
    load();
    return () => { for (const o of off) void Promise.resolve(o).then((f) => (typeof f === "function" ? f() : undefined), () => undefined); };
  }, [api, load]);
  if (listeners === undefined) return null;
  // It is his pick once its key is there.
  const giveKey = (l: Listener) => run(() => Promise.all([api.host.call<{ ok: boolean }>("pickWithKey", { id: l.id }), open(keyOf(l))]));
  const set = (key: string, value: string) => run(() => api.settings.set(key, value), load);
  const used = listeners.find((l) => l.used === true);
  return (
    <>
      <WhoListens listeners={listeners} onPick={(v) => set("listener", v)} onKey={giveKey} />
      {(used !== undefined || language !== "") && (
        <LanguageRow all={languages} value={language} onPick={(v) => { setLanguage(v); set("language", v); }} />
      )}
      {speakers !== undefined && speakers.choices.length >= 2 && <One label={S.answers} help={S.answersDetail} choices={speakers.choices} now={speakers.now} onPick={(v) => set("speaker", v)} />}
      {error}
      <TalkRows />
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
