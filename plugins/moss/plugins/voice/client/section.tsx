// The Voice section of Settings (`settings.section`), filled by MOSS Voice: whether replies are spoken at all ("Speak
// replies", this plugin's own `speakReplies`). Which voice speaks
// isn't kept here: its own point `moss.voice.modes` takes one filler at a time (P4), and Settings draws its picker (titled "Voice")
// and tells the user when the one they picked stops. Then what coding sessions use of it: who writes down what the person says there (or why nobody can), in
// which language, and the voice they answer in. A choice shows only where there is one.
import { HelpMark, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useId, useState } from "react";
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

interface Listener { id: string; name: string; ready: boolean; why?: string; unsaid?: true; languages?: string[]; about?: string; used?: true }
interface Speakers { now?: string; choices: { id: string; name: string }[] }

function One({ label, help, notes, choices, now, onPick }: { label: string; help: string; /** Said under it. */ notes?: readonly string[]; choices: readonly { id: string; name: string }[]; now: string | undefined; onPick: (id: string) => void }) {
  const id = useId();
  return (
    <div className="cl-settings__row" role="group" aria-labelledby={id}>
      <div className="cl-settings__text"><span className="cl-settings__label" id={id}>{label}<HelpMark text={help} /></span>{notes?.map((n) => <span key={n} className="cl-settings__detail">{n}</span>)}</div>
      <div className="cl-settings__control">
        <div className="cl-settings__three" role="radiogroup" aria-label={label}>
          {choices.map((c) => <button key={c.id} type="button" role="radio" aria-checked={c.id === now} className="cl-settings__three-option" onClick={() => onPick(c.id)}>{c.name}</button>)}
        </div>
      </div>
    </div>
  );
}

function CodingRows() {
  const api = usePluginApi();
  const id = useId();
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
  if (listeners === undefined) return null;
  const set = (key: string, value: string) => void Promise.resolve(api.settings.set(key, value)).then(load, load);
  const used = listeners.find((l) => l.used === true);
  // One that doesn't say whether it is set up can be picked, and is used once it is.
  const offered = listeners.filter((l) => l.ready || l.unsaid === true);
  // What the one used says of itself (what it costs, where the words go), else why nobody listens.
  const notes = used !== undefined ? (used.about !== undefined ? [used.about] : [])
    : [...(offered.length > 0 ? [S.listensPick] : []), ...listeners.filter((l) => !l.ready && l.unsaid !== true).map((l) => S.listensNot(l.name, l.why ?? "")), ...(listeners.length === 0 ? [S.listensNobody] : [])];
  // The languages it says it writes down, else the usual ones.
  const languages = used?.languages ?? LANGUAGES;
  return (
    <>
      {offered.length >= 2 || (offered.length === 1 && used === undefined) ? <One label={S.listens} help={S.listensDetail} notes={notes} choices={offered} now={used?.id} onPick={(v) => set("listener", v)} /> : (
        <div className="cl-settings__row" role="group" aria-labelledby={id}>
          <div className="cl-settings__text">
            <span className="cl-settings__label" id={id}>{S.listens}<HelpMark text={S.listensDetail} /></span>
            {notes.map((n) => <span key={n} className="cl-settings__detail">{n}</span>)}
          </div>
          {used !== undefined && <div className="cl-settings__control"><span className="cl-settings__detail">{used.name}</span></div>}
        </div>
      )}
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
