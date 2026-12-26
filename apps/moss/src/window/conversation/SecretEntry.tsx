import { windowText } from "../window-text";
import { useRef, useState } from "react";
import type { SecretPrompt } from "@waifucave/moss-protocol";
import { bridge } from "../bridge";

// The password lives in this uncontrolled field only, never the composer, a draft or the view.
export function SecretEntry({ prompt }: { prompt: SecretPrompt }) {
  const field = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const submit = (cancel: boolean) => {
    if (busy || !field.current || (!cancel && !field.current.value)) return;
    const sending = bridge().submitSecret(prompt.request, cancel ? null : field.current.value);
    field.current.value = "";
    setBusy(true);
    void sending.catch(() => false).then(ok => { setBusy(false); setFailed(!ok); });
  };
  return <form className="banner" autoComplete="off" onSubmit={e => { e.preventDefault(); submit(false); }}>
    <label>{prompt.replacing ? windowText("moss.bots.replace") : windowText("moss.bots.save")} <bdi>{prompt.name}</bdi>
      <input className="field" ref={field} type="password" maxLength={8192} autoComplete="new-password" spellCheck={false} disabled={busy} />
    </label>
    <span><bdi>{prompt.purpose}</bdi> {windowText("moss.bots.keptOutOfChat")}</span>
    <button className="text-button" type="submit" disabled={busy}>{windowText("moss.bots.save")}</button>
    <button className="text-button" type="button" disabled={busy} onClick={() => submit(true)}>{windowText("moss.bots.cancel")}</button>
    {failed && <span role="alert">{windowText("moss.bots.couldnTSaveTryAgain")}</span>}
  </form>;
}
