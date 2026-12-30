// The messages that wait for the running turn's end, over the box: each a line with what can be done with it.
import { iconComponent } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useReducer, useRef, useState, type MouseEvent } from "react";
import { IconArrowUp, IconCross } from "./icons";
import { S } from "./strings";
import type { ComposerWaiting } from "./types";

const IconEdit = iconComponent("edit", 16, "cl-composer-icon");

type Do = "send" | "edit" | "back";

/** A message that is sent, edited or taken back keeps its line, greyed, so the next one never comes under a second press: with the pointer until that has
 *  left the list, with a key until the list is without it and the key is up. Then the focus goes to the same button of the next line. */
export function Waiting({ messages, joins, onNone }: { messages: readonly ComposerWaiting[]; joins: boolean; /** The last one went by a key: where the focus goes. */ onNone?: () => void }) {
  const now = joins ? S.waitingSendJoins : S.waitingSendStops;
  const list = useRef<HTMLUListElement>(null);
  /** The lines as they stood at the first press; undefined, the list as it is. */
  const [stood, setStood] = useState<readonly ComposerWaiting[] | undefined>(undefined);
  const [pressed, setPressed] = useState<ReadonlyMap<string, "going" | "went">>(new Map());
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const pointed = useRef(false);
  const keyed = useRef<{ id: string; what: Do } | undefined>(undefined);
  const keyDown = useRef(false);

  const live = new Map(messages.map((m) => [m.id, m]));
  const rows = stood === undefined ? messages : [...stood.map((m) => live.get(m.id) ?? m), ...messages.filter((m) => !stood.some((s) => s.id === m.id))];
  const done = (m: ComposerWaiting) => pressed.has(m.id) || !live.has(m.id);

  const press = (m: ComposerWaiting, what: Do, act: () => void | Promise<boolean>) => (e: MouseEvent) => {
    if (done(m)) return;
    if (e.detail > 0) pointed.current = true;
    else keyed.current = { id: m.id, what };
    setStood((was) => was ?? rows);
    setPressed((was) => new Map(was).set(m.id, "going"));
    void Promise.resolve(act()).then((ok) => setPressed((was) => {
      const next = new Map(was);
      if (ok === false) next.delete(m.id); else next.set(m.id, "went");
      return next;
    }));
  };

  /** The list as it is again. One still on its way stays greyed. */
  const letGo = () => {
    pointed.current = false;
    keyed.current = undefined;
    setStood(undefined);
    setPressed((was) => new Map([...was].filter(([, how]) => how === "going")));
  };
  const holds = stood !== undefined || pressed.size > 0;
  useEffect(() => {
    if (!holds) return;
    const moved = (e: PointerEvent) => { if (pointed.current && !(e.target instanceof Node && list.current?.contains(e.target))) letGo(); };
    const up = () => { keyDown.current = false; redraw(); };
    document.addEventListener("pointermove", moved);
    document.addEventListener("keyup", up);
    window.addEventListener("blur", up);
    return () => { document.removeEventListener("pointermove", moved); document.removeEventListener("keyup", up); window.removeEventListener("blur", up); };
  }, [holds]); // eslint-disable-line react-hooks/exhaustive-deps

  // After a key's press: once its line is out of the list and the key is up.
  useEffect(() => {
    const k = keyed.current;
    if (k === undefined || keyDown.current || (live.has(k.id) && pressed.has(k.id))) return;
    keyed.current = undefined;
    if (!live.has(k.id) && k.what !== "edit" && list.current?.contains(document.activeElement)) {
      const at = rows.findIndex((m) => m.id === k.id);
      const next = [...rows.slice(at + 1), ...rows.slice(0, at).reverse()].find((m) => !done(m));
      if (next === undefined) onNone?.();
      else list.current.querySelector<HTMLElement>(`[data-waits="${next.id}"] [data-do="${k.what}"]`)?.focus();
    }
    // Beside one the pointer pressed, only this line goes.
    if (!pointed.current) letGo();
    else setStood((was) => was?.filter((m) => m.id !== k.id));
  });

  if (rows.length === 0) return null;
  return (
    <ul ref={list} className="cl-composer__waiting" aria-label={S.waiting}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") keyDown.current = true; }}
      // (Space presses as it comes up, before anything is held here.)
      onKeyUp={() => { keyDown.current = false; }}
      onBlur={(e) => { if (holds && !pointed.current && !keyDown.current && e.relatedTarget !== null && !e.currentTarget.contains(e.relatedTarget)) letGo(); }}>
      {rows.map((m) => {
        const off = done(m) || undefined;
        return (
          <li key={m.id} className="cl-composer__waits" data-waits={m.id} data-done={off}>
            <span className="cl-composer__waits-text" title={m.text}>{m.text}</span>
            {m.attachments > 0 && <span className="cl-composer__waits-files">{S.waitingFiles(m.attachments)}</span>}
            {/* Not `disabled`: the button pressed with a key keeps the focus until the next one has it. */}
            <button type="button" className="cl-composer__waits-do" data-do="send" aria-disabled={off} aria-label={now} title={now} onClick={press(m, "send", m.onSendNow)}><IconArrowUp /></button>
            {m.onEdit && <button type="button" className="cl-composer__waits-do" data-do="edit" aria-disabled={off} aria-label={S.waitingEdit} title={S.waitingEdit} onClick={press(m, "edit", m.onEdit)}><IconEdit /></button>}
            <button type="button" className="cl-composer__waits-do" data-do="back" aria-disabled={off} aria-label={S.waitingBack} title={S.waitingBack} onClick={press(m, "back", m.onTakeBack)}><IconCross /></button>
          </li>
        );
      })}
    </ul>
  );
}
