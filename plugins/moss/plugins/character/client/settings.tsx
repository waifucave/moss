// The avatar plugin's Settings section (`settings.section`): the figures the installed packs offer (and the person's own
// models it keeps), one picked at a time, and whether it also shows on the screen. Each is this plugin's own setting,
// changed by the person's press here (`settings.set`).
import { errorWords, HelpMark, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useId, useState } from "react";
import { ownModelsOf, useFigure, useSetting } from "./choice";
import { S } from "./strings";

const initial = (name: string) => name.trim().charAt(0).toUpperCase() || "?";

export function FigureSettings() {
  const api = usePluginApi();
  const labelId = useId();
  const { choices, formats, shown, ready } = useFigure();
  const onScreen = useSetting<boolean>("onScreen") === true;
  const overFullScreen = useSetting<boolean>("overFullScreen") === true;
  const inPictures = useSetting<boolean>("inPictures") === true;
  const followBots = useSetting<boolean>("followBots") !== false;
  const own = ownModelsOf(useSetting<string>("ownModels"));
  const [said, setSaid] = useState<string | undefined>(undefined);
  if (!ready) return null;
  const set = (key: string, value: unknown) => { setSaid(undefined); void api.settings.set(key, value).catch((e: unknown) => setSaid(errorWords(e))); };
  // The app's own picker hands a token, never a path; the host half copies the model into this plugin's own data.
  const add = async (pick: "folder" | "file") => {
    const r = pick === "folder" ? await api.files?.pickFolder?.() : await api.files?.pickOpen?.({ multiple: false });
    const grant = r !== undefined && "grants" in r ? r.grants[0] : undefined;
    if (grant === undefined) return;
    setSaid(S.adding);
    const answer = await api.host.call<{ model?: { name: string }; refused?: string }>("importModel", { token: grant.token, name: grant.name }, { timeoutMs: 120_000 }).catch((e: unknown): { model?: { name: string }; refused?: string } => ({ refused: errorWords(e) }));
    setSaid(answer.model !== undefined ? S.added(answer.model.name) : answer.refused);
  };
  const remove = async (file: string) => {
    const answer = await api.host.call<{ removed?: true; refused?: string }>("removeModel", { file }).catch((e: unknown) => ({ refused: errorWords(e) }));
    setSaid(answer.refused);
  };
  return (
    <section className="cl-figure-settings" aria-labelledby={labelId}>
      <h3 className="cl-settings__subhead" id={labelId}>{S.pick}<HelpMark text={S.settingsDetail} /></h3>
      {choices.length === 0 ? <p className="cl-figure-settings__empty">{S.none}</p> : (
        <ul className="cl-figure-settings__figures" role="radiogroup" aria-label={S.pick}>
          {choices.map((c) => {
            const drawn = formats.some((f) => f.format === c.format);
            return (
              <li key={c.id}>
                <button type="button" role="radio" aria-checked={shown?.id === c.id} disabled={!drawn} className="cl-figure-settings__figure" data-figure={c.id} onClick={() => set("figure", c.id)}>
                  {c.portrait ? <img className="cl-figure-settings__face" src={c.portrait} alt="" /> : <span className="cl-figure-settings__face" aria-hidden="true">{initial(c.name)}</span>}
                  <span className="cl-figure-settings__name">{c.name}</span>
                  <span className="cl-figure-settings__from">{c.from === "own" ? S.own : drawn ? S.from(c.from) : S.notDrawn(c.format)}</span>
                  {c.license !== undefined && <span className="cl-figure-settings__from" title={S.license}>{c.license}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="cl-figure-settings__own">
        <h3 className="cl-settings__subhead">{S.yours}<HelpMark text={S.yoursDetail} /></h3>
        {own.length > 0 && (
          <ul className="cl-figure-settings__own-list">
            {own.map((m) => (
              <li key={m.file}>
                <span className="cl-figure-settings__name">{m.name}</span>
                <button type="button" className="cl-settings__button" data-own={m.file} onClick={() => void remove(m.file)}>{S.remove(m.name)}</button>
              </li>
            ))}
          </ul>
        )}
        <div className="cl-figure-settings__add">
          <button type="button" className="cl-settings__button" data-add="folder" onClick={() => void add("folder")}>{S.addFolder}</button>
          <button type="button" className="cl-settings__button" data-add="file" onClick={() => void add("file")}>{S.addFile}</button>
        </div>
        {said !== undefined && <p className="cl-figure-settings__said" role="status">{said}</p>}
      </div>
      <Switch label={S.onScreen} help={S.onScreenDetail} on={onScreen} onSet={(on) => set("onScreen", on)} />
      <Switch label={S.overFullScreen} help={S.overFullScreenDetail} on={overFullScreen} onSet={(on) => set("overFullScreen", on)} />
      <Switch label={S.inPictures} help={S.inPicturesDetail} on={inPictures} onSet={(on) => set("inPictures", on)} />
      <Switch label={S.followBots} on={followBots} onSet={(on) => set("followBots", on)} />
    </section>
  );
}

/** A switch as Settings' own rows draw it. */
function Switch({ label, help, on, onSet }: { label: string; help?: string; on: boolean; onSet: (on: boolean) => void }) {
  return (
    <div className="cl-settings__row" role="group" aria-label={label}>
      <div className="cl-settings__text"><span className="cl-settings__label">{label}{help !== undefined && <HelpMark text={help} />}</span></div>
      <div className="cl-settings__control">
        <button type="button" role="switch" aria-checked={on} aria-label={label} className="cl-settings__switch" onClick={() => onSet(!on)}><span className="cl-settings__knob" /></button>
      </div>
    </div>
  );
}
