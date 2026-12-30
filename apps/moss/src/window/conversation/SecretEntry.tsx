import { windowText } from "../window-text";
import { useLayoutEffect, useRef, useState } from "react";
import type { SecretPrompt } from "@waifucave/moss-protocol";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { approval } from "./bubble";
import { outline } from "./corners";
import { bridge } from "../bridge";

/** A bot asks for a secret: a card in the chat with the ground, the rim and the corners of the others. The secret lives in this uncontrolled field only,
 *  never the composer, a draft or the view. */
export function SecretEntry({ prompt, accent }: { prompt: SecretPrompt; /** The bot's colour. */ accent?: string }) {
  const field = useRef<HTMLInputElement>(null), form = useRef<HTMLFormElement>(null);
  const look = approval(accent), why = `secret-why-${prompt.request}`;
  const [filled, setFilled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const submit = (cancel: boolean) => {
    if (busy || !field.current || (!cancel && !field.current.value)) return;
    const sending = bridge().submitSecret(prompt.request, cancel ? null : field.current.value);
    field.current.value = "";
    setFilled(false);
    setBusy(true);
    void sending.catch(() => false).then(ok => { setBusy(false); setFailed(!ok); });
  };
  // Its buttons are Apple's continuous pill, as on every permission card.
  useLayoutEffect(() => {
    if (typeof ResizeObserver !== "function" || typeof CSS === "undefined" || !CSS.supports("border-shape", "shape(from 0px 0px, line to 1px 1px, close)")) return;
    const sizes = new ResizeObserver((all) => { for (const { target } of all) if (target instanceof HTMLElement && target.offsetHeight > 0) target.style.setProperty("border-shape", outline(target.offsetWidth, target.offsetHeight)); });
    form.current?.querySelectorAll(".secret-card__answers button").forEach((el) => sizes.observe(el));
    return () => sizes.disconnect();
  }, []);
  return <form ref={form} className="secret-card" data-secret-card autoComplete="off" style={{ "--approve": look.fill, "--approve-ink": look.ink } as React.CSSProperties} onSubmit={e => { e.preventDefault(); submit(false); }}
    onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); e.stopPropagation(); submit(true); } }}>
    <div><h2 id={`secret-${prompt.request}`}>{prompt.replacing ? windowText("moss.bots.secret.replace", { name: prompt.name }) : windowText("moss.bots.secret.save", { name: prompt.name })}</h2><button type="button" className="secret-card__why" aria-label={windowText("moss.bots.secret.where")} popoverTarget={why}><MossIcon name="help" size={18} /></button><p><bdi>{prompt.purpose}</bdi></p></div>
    <input ref={field} className="ask__option" type="password" aria-labelledby={`secret-${prompt.request}`} placeholder={windowText("moss.bots.secret.placeholder")} onCopy={e => e.preventDefault()} onCut={e => e.preventDefault()} onDragStart={e => e.preventDefault()} maxLength={8192} autoComplete="new-password" spellCheck={false} disabled={busy} onInput={(e) => setFilled(e.currentTarget.value !== "")} />
    <p id={why} className="secret-card__where" popover="auto">{windowText("moss.bots.secret.help")}</p>
    {failed && <small role="alert"><MossIcon name="alert" size={14} />{windowText("moss.bots.secret.failed")}</small>}
    <div className="secret-card__answers">
      <button type="submit" disabled={busy || !filled}>{windowText("moss.bots.save")}</button>
      <button type="button" disabled={busy} onClick={() => submit(true)}>{windowText("moss.bots.release.later")}</button>
    </div>
  </form>;
}

/** The secret just given: its name, on one line, in a block like a link's. The secret itself is never shown. */
export function SavedSecret({ name }: { name: string }) {
  return <div className="basic-reply secret-saved" data-part="links" data-secret-saved>
    <div className="basic-session" role="note" aria-label={windowText("moss.bots.secret.saved", { name })}>
      <span className="basic-session__mark"><MossIcon name="key" size={20} /></span>
      <span className="basic-session__words"><bdi className="basic-session__name" title={name}>{name}</bdi></span>
      <MossIcon name="check-circle" size={18} />
    </div>
  </div>;
}
