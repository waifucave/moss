// Under the person's own message in a chat: ask it again, or write it anew in its place. Neither takes anything away. Asked again, the same words
// go out once more (after a failed turn by the engine's own "Try again"). Written anew, the chat goes on from there, and the message says
// which of its versions one sees, with a way to the others and what followed them (`SessionView.chat.version`).
import { errorWords } from "@waifucave/moss-plugin-sdk/ui";
import type { MessageVersions } from "@waifucave/moss-plugin-sdk/chat-versions";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { MessageContext } from "../context";
import { IconAgain, IconChevron, IconChevronLeft, IconEdit } from "../icons";
import { S } from "../strings";
import type { ConversationItem, UserItem } from "../types";

export interface Asked {
  /** The last message, while the agent rests: it can be asked again. `failed`: its turn ended in an error. */
  again?: { seq: number; failed: boolean };
  /** The messages that can be written anew while it rests: the first after an answer, and the chat's first. */
  edit: number[];
  /** By message: its versions. */
  versions: Record<number, MessageVersions>;
}

export function askedOf(items: readonly ConversationItem[], running: boolean, hasEarlier: boolean, versions: readonly MessageVersions[] = []): Asked {
  const edit: number[] = [];
  // Where the chat goes on above what is read, nobody knows what stood before the first message here.
  let open = !hasEarlier;
  let last: UserItem | undefined;
  for (const i of items) {
    if (i.kind === "bot" && i.seq !== undefined && i.streaming !== true) open = true;
    if (i.kind !== "user" || i.seq === undefined) continue;
    if (open) edit.push(i.seq);
    open = false;
    last = i;
  }
  const mine = items.filter((i): i is UserItem => i.kind === "user" && i.seq !== undefined);
  const first = items.find((i) => (i as { seq?: number }).seq !== undefined) as { seq: number } | undefined;
  const has = versions.flatMap((v) => {
    const m = !hasEarlier || (first !== undefined && first.seq < v.at) ? mine.find((i) => i.seq! >= v.at) : undefined;
    return m === undefined ? [] : [[m.seq!, v] as const];
  });
  const end = items.at(-1);
  return {
    edit: running ? [] : edit, versions: Object.fromEntries(has),
    ...(running || last?.seq === undefined || (end?.kind === "note" && end.tone === "error" && !end.retry) ? {} : { again: { seq: last.seq, failed: end?.kind === "note" && end.retry === true } }),
  };
}

/** A message's words to be sent or written anew: a file it named stands there by its name, which the agent finds it by. */
export function wordsAnew(item: Pick<UserItem, "text" | "attachments">): string {
  return item.text.replace(/\[(Image|File) #(\d+)\]/g, (all, kind: string, n: string) => {
    const a = item.attachments?.find((x) => x.n === Number(n) && x.kind === (kind === "Image" ? "image" : "file"));
    return a === undefined ? all : a.name;
  }).trim();
}

/** Whether this message can be written anew here. */
export const canEdit = (item: UserItem, ctx: MessageContext): boolean =>
  ctx.actions.onEditMessage !== undefined && item.seq !== undefined && ctx.asked?.edit.includes(item.seq) === true && wordsAnew(item) !== "";

export function AskedSigns({ item, ctx, onNote, onEdit }: { item: UserItem; ctx: MessageContext; onNote: (note: string | undefined) => void; onEdit: () => void }) {
  const [going, setGoing] = useState(false);
  const words = wordsAnew(item);
  const { onAgain } = ctx.actions;
  const again = onAgain !== undefined && item.seq !== undefined && words !== "" && ctx.asked?.again?.seq === item.seq ? ctx.asked.again : undefined;
  return (
    <>
      {again !== undefined && (
        <button type="button" className="cl-conv-action" data-asked="again" aria-label={S.tryAgain} title={S.tryAgain} disabled={going} onClick={() => {
          setGoing(true);
          onNote(undefined);
          onAgain!(words, again.failed).catch((err: unknown) => onNote(err instanceof Error && err.message !== "" ? errorWords(err) : S.tryAgainRefused)).finally(() => setGoing(false));
        }}><IconAgain /></button>
      )}
      {canEdit(item, ctx) && <button type="button" className="cl-conv-action" data-asked="edit" aria-label={S.editMessage} title={S.editMessage} onClick={onEdit}><IconEdit /></button>}
    </>
  );
}

/** Which of its versions is shown, with an arrow to each side. */
export function Versions({ item, ctx }: { item: UserItem; ctx: MessageContext }) {
  const v = item.seq === undefined ? undefined : ctx.asked?.versions[item.seq];
  const { onVersion } = ctx.actions;
  if (v === undefined || onVersion === undefined) return null;
  const to = (n: number) => ({ disabled: v.ids[n] === undefined, onClick: () => onVersion(v.ids[n]!, v.at) });
  return (
    <span className="cl-conv-user__versions">
      <button type="button" className="cl-conv-action" aria-label={S.versionBefore} title={S.versionBefore} {...to(v.now - 1)}><IconChevronLeft /></button>
      <span>{S.versionOf(v.now + 1, v.ids.length)}</span>
      <button type="button" className="cl-conv-action" aria-label={S.versionAfter} title={S.versionAfter} {...to(v.now + 1)}><IconChevron /></button>
    </span>
  );
}

/** The message in its place, to be written anew: Enter sends, Escape leaves it as it was. */
export function EditMessage({ item, ctx, onDone }: { item: UserItem; ctx: MessageContext; onDone: () => void }) {
  const [words, setWords] = useState(() => wordsAnew(item));
  const [going, setGoing] = useState(false);
  const [why, setWhy] = useState<string | undefined>(undefined);
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = field.current;
    if (el === null) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [words]);
  useLayoutEffect(() => { const el = field.current; el?.focus(); el?.setSelectionRange(el.value.length, el.value.length); }, []);
  const ready = canEdit(item, ctx) && !going && words.trim() !== "";
  const send = () => {
    if (!ready) return;
    setGoing(true);
    setWhy(undefined);
    ctx.actions.onEditMessage!({ seq: item.seq!, text: words.trim() }).then(onDone, (err: unknown) => { setGoing(false); setWhy(err instanceof Error && err.message !== "" ? errorWords(err) : S.editRefused); });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onDone(); }
    if (e.key === "Enter" && !e.shiftKey && !e.altKey) { e.preventDefault(); if (!e.repeat) send(); }
  };
  return (
    <div className="cl-conv-user__edit">
      <textarea ref={field} className="cl-conv-user__field" rows={1} value={words} aria-label={S.editMessage} disabled={going} onChange={(e) => setWords(e.target.value)} onKeyDown={onKeyDown} />
      <div className="cl-conv-user__edit-row">
        {why !== undefined && <span className="cl-conv-user__why" role="status">{why}</span>}
        <button type="button" className="cl-conv-user__cancel" onClick={onDone}>{S.editCancel}</button>
        <button type="button" className="cl-conv-user__send" disabled={!ready} onClick={send}>{S.editSend}</button>
      </div>
    </div>
  );
}
