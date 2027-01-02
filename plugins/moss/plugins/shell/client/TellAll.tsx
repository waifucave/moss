// "Tell every session": the person's words to all of a project's sessions at once, wherever each runs. The window stays while one of them
// didn't get it for sure, and names it with its environment.
import type { ProjectMissed, ProjectToldAll } from "@waifucave/moss-plugin-sdk/ui";
import { Answer, Answers } from "@waifucave/moss-plugin-sdk/answers";
import { saidWords, errorWords, useCore } from "@waifucave/moss-plugin-sdk/ui";
import { OverGround, WindowOver } from "@waifucave/moss-plugin-sdk/window-over";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { S } from "./strings";

/** Words not sent yet, by project: they are there again when the person comes back from what waited under the window. */
const unsent = new Map<string, string>();
export const hasUnsent = (project: string): boolean => unsent.has(project);

type Answer = ProjectToldAll | { refused: { why: string } } | undefined;
const why = (m: ProjectMissed): string => (m.why === "off" ? S.projectOff(m.environment) : m.why === "unsure" ? S.notSure(m.environment) : m.words ?? S.projectNotDone);

export function TellAll({ project, name, from, aside, onClose, said }: { project: string; name: string; /** The button that opened it. */ from: HTMLElement | null; /** Something in the conversation under it waits for the person: nothing is drawn, and what was written is kept. */ aside: boolean; onClose(): void; /** What came of it (the gallery's pictures). */ said?: ProjectToldAll }) {
  const core = useCore();
  const [text, setWords] = useState(() => unsent.get(project) ?? "");
  const setText = (words: string) => { setWords(words); if (words === "") unsent.delete(project); else unsent.set(project, words); };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [told, setTold] = useState<ProjectToldAll | undefined>(said);
  // The same words sent again after a slip are the same message: no session gets them twice.
  const id = useRef({ text: "", id: "" });
  const send = () => {
    const words = text.trim();
    if (core === undefined || busy || words === "") return;
    if (id.current.text !== words) id.current = { text: words, id: crypto.randomUUID() };
    setBusy(true);
    setError("");
    void (core.call("projects.tell", { id: project, text: words, clientMessageId: id.current.id }) as Promise<Answer>).then((r) => {
      setBusy(false);
      if (r === undefined || "refused" in r) return setError(r === undefined ? S.projectNotDone : saidWords(r.refused.why));
      if (r.told > 0 || r.missed.length > 0) unsent.delete(project);
      if (r.told > 0 && r.missed.length === 0) return onClose();
      if (r.told === 0 && r.missed.length === 0) return setError(S.noSessionsToTell);
      setTold(r);
    }, (e: unknown) => { setBusy(false); setError(e instanceof Error ? errorWords(e) : S.projectNotDone); });
  };
  const close = () => { if (busy) return; unsent.delete(project); onClose(); };
  // Words written and not sent: the window stays for them through Escape and a press beside it. Its cross and Cancel still close it.
  const leave = () => { if (told !== undefined || text.trim() === "") close(); };
  if (aside) return null;
  return createPortal(
    <OverGround before={from} onAside={leave}>
      <WindowOver title={S.tellAll} closeLabel={S.closeWindow} onClose={close} onEscape={leave} className="cl-tell"
        foot={<Answers>{told === undefined
          ? <><Answer disabled={busy} onPress={close}>{S.cancel}</Answer><Answer main keyed disabled={busy || text.trim() === ""} onPress={send}>{S.send}</Answer></>
          : <Answer main onPress={onClose}>{S.done}</Answer>}</Answers>}>
        {told === undefined ? (
          <>
            <textarea className="cl-tell__text" aria-label={S.tellAllLabel(name)} placeholder={S.tellAllHint} rows={5} maxLength={100_000} autoFocus disabled={busy} value={text} onChange={(e) => setText(e.target.value)} />
            {error !== "" && <p className="cl-side__note" role="alert">{error}</p>}
          </>
        ) : (
          <div role="status">
            <p className="cl-tell__sum">{S.toldSome(told.told, told.missed.length)}</p>
            <ul className="cl-tell__missed">{told.missed.map((m) => <li key={m.session}><span>{m.title ?? S.untitledSession}</span><span>{why(m)}</span></li>)}</ul>
          </div>
        )}
      </WindowOver>
    </OverGround>, from?.closest(".cl-window") ?? document.body);
}
