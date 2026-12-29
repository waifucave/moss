// What stands beside a session, from its replies (the owner, 2026-12-23): a new session that goes on from one, and in a side chat the way
// back: a reply, or the words marked in it, sent to the main conversation as the person's message. Nothing goes there by itself.
import { errorWords } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import type { MessageContext } from "../context";
import { IconCheck, IconPin, IconSendOn } from "../icons";
import { S } from "../strings";
import type { ConversationItem } from "../types";

/** The replies a new session can go on from. A running turn's own replies aren't finished; an agent that copies its conversation only as
 *  it stands goes on from the last one, once it is at rest. */
export function branchableOf(items: readonly ConversationItem[], running: boolean, from: "answer" | "end" = "answer"): NonNullable<MessageContext["branchable"]> {
  if (from === "end") {
    const last = running ? undefined : items.findLast((i) => i.kind === "bot");
    return { only: last?.kind === "bot" && last.seq !== undefined ? last.seq : -1 };
  }
  if (!running) return {};
  const asked = items.findLast((i) => i.kind === "user");
  return { before: asked?.kind === "user" && asked.seq !== undefined ? asked.seq : -1 };
}

export function canBranch(b: MessageContext["branchable"], seq: number | undefined): boolean {
  if (b === undefined || seq === undefined) return false;
  return (b.only === undefined || b.only === seq) && (b.before === undefined || seq < b.before);
}

/** Pins an answer, to find it again in the session's overview, or takes the pin off. */
export function Pin({ seq, on, pin, onNote }: { seq: number; on: boolean; pin: (seq: number, on: boolean) => Promise<unknown>; onNote: (note: string | undefined) => void }) {
  const press = () => {
    onNote(undefined);
    pin(seq, !on).catch((err: unknown) => onNote(err instanceof Error && err.message !== "" ? errorWords(err) : S.actionFailed));
  };
  return <button type="button" className="cl-conv-action" data-pin="" aria-pressed={on} aria-label={on ? S.unpin : S.pin} title={on ? S.unpin : S.pin} onClick={press}><IconPin selected={on} /></button>;
}

/** Sends words on, once per press; says so where it stood. */
export function SendOn({ text, send, onNote, onSent }: { text: () => string; send: (text: string) => Promise<unknown>; onNote: (note: string | undefined) => void; onSent?: () => void }) {
  const [state, setState] = useState<"going" | "sent" | undefined>(undefined);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const press = () => {
    const words = text().trim();
    if (state === "going" || words === "") return;
    setState("going");
    onNote(undefined);
    send(words).then(
      () => { if (live.current) { setState("sent"); onSent?.(); } },
      (err: unknown) => { if (live.current) { setState(undefined); onNote(err instanceof Error && err.message !== "" ? errorWords(err) : S.actionFailed); } },
    );
  };
  return (
    <button type="button" className="cl-conv-action cl-conv-send-on" data-sent={state === "sent" || undefined} aria-busy={state === "going" || undefined} disabled={state === "going"}
      onMouseDown={(e) => e.preventDefault() /* the marked words stay marked */} onClick={press}>
      {state === "sent" ? <IconCheck /> : <IconSendOn />}
      <span>{state === "sent" ? S.sentOn : S.sendOn}</span>
    </button>
  );
}

/** The words marked in one reply or message of this view, and where the mark ends. */
function markedIn(root: HTMLElement): { text: string; at: number; top: number } | undefined {
  const sel = globalThis.getSelection?.();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return undefined;
  const text = sel.toString().trim();
  const range = sel.getRangeAt(0);
  const at = range.commonAncestorContainer instanceof Element ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
  if (text === "" || at === null || !root.contains(at)) return undefined;
  const r = range.getBoundingClientRect?.() ?? { left: 0, width: 0, bottom: 0 };
  const box = root.getBoundingClientRect();
  return { text, at: r.left + r.width / 2 - box.left, top: Math.max(0, Math.min(r.bottom - box.top + 6, box.height - 40)) };
}

/** Over marked words in a side chat: the one thing to do with them. It stands under the mark while there is one. */
export function SendMarked({ root, send }: { root: RefObject<HTMLElement | null>; send: (text: string) => Promise<unknown> }) {
  const [marked, setMarked] = useState<{ text: string; at: number; top: number } | undefined>(undefined);
  const [note, setNote] = useState<string | undefined>(undefined);
  useEffect(() => {
    const read = () => { setNote(undefined); setMarked(root.current === null ? undefined : markedIn(root.current)); };
    const away = () => setMarked(undefined);
    const el = root.current;
    document.addEventListener("selectionchange", read);
    // The words move with the page; the pill would stay behind.
    el?.addEventListener("scroll", away, true);
    return () => { document.removeEventListener("selectionchange", read); el?.removeEventListener("scroll", away, true); };
  }, [root]);
  if (marked === undefined) return null;
  return (
    <div className="cl-conv-marked" style={{ "--cl-marked-at": `${marked.at}px`, top: marked.top } as CSSProperties}>
      <div className="cl-conv-marked__pill">
        <SendOn key={marked.text} text={() => marked.text} send={send} onNote={setNote} />
        {note !== undefined && <span role="status">{note}</span>}
      </div>
    </div>
  );
}
