// Under the person's own message in a chat: ask it again, and go back to before it with its words in the box. Neither takes anything away:
// the same words go out once more (after a failed turn by the engine's own "Try again"), and going back opens a chat of its own.
import { useState } from "react";
import type { MessageContext } from "../context";
import { IconAgain, IconEdit } from "../icons";
import { S } from "../strings";
import type { ConversationItem, UserItem } from "../types";

export interface Asked {
  /** The last message, while the agent rests: it can be asked again. `failed`: its turn ended in an error. */
  again?: { seq: number; failed: boolean };
  /** By message: the answer before it, to go on from; `null` for the chat's first. One with neither isn't here. */
  before: Record<number, number | null>;
}

export function askedOf(items: readonly ConversationItem[], running: boolean, hasEarlier: boolean): Asked {
  const before: Asked["before"] = {};
  let answer: number | undefined;
  let last: UserItem | undefined;
  for (const i of items) {
    if (i.kind === "bot" && i.seq !== undefined && i.streaming !== true) answer = i.seq;
    if (i.kind !== "user" || i.seq === undefined) continue;
    if (answer !== undefined) before[i.seq] = answer;
    else if (last === undefined && !hasEarlier) before[i.seq] = null;
    last = i;
  }
  const end = items.at(-1);
  return { before, ...(running || last?.seq === undefined ? {} : { again: { seq: last.seq, failed: end?.kind === "note" && end.retry === true } }) };
}

/** A message's words to be sent or written anew: a file it named stands there by its name, which the agent finds it by. */
export function wordsAnew(item: Pick<UserItem, "text" | "attachments">): string {
  return item.text.replace(/\[(Image|File) #(\d+)\]/g, (all, kind: string, n: string) => {
    const a = item.attachments?.find((x) => x.n === Number(n) && x.kind === (kind === "Image" ? "image" : "file"));
    return a === undefined ? all : a.name;
  }).trim();
}

export function AskedSigns({ item, ctx, onNote }: { item: UserItem; ctx: MessageContext; onNote: (note: string | undefined) => void }) {
  const [going, setGoing] = useState(false);
  const words = wordsAnew(item);
  const { onAgain, onEditMessage } = ctx.actions;
  const asked = ctx.asked;
  if (asked === undefined || item.seq === undefined || words === "") return null;
  const again = onAgain !== undefined && asked.again?.seq === item.seq ? asked.again : undefined;
  const after = asked.before[item.seq];
  return (
    <>
      {again !== undefined && (
        <button type="button" className="cl-conv-action" data-asked="again" aria-label={S.tryAgain} title={S.tryAgain} disabled={going} onClick={() => {
          setGoing(true);
          onNote(undefined);
          onAgain!(words, again.failed).catch((err: unknown) => onNote(err instanceof Error && err.message !== "" ? err.message : S.tryAgainRefused)).finally(() => setGoing(false));
        }}><IconAgain /></button>
      )}
      {onEditMessage !== undefined && after !== undefined && (
        <button type="button" className="cl-conv-action" data-asked="edit" aria-label={S.editMessage} title={S.editMessage} onClick={() => onEditMessage({ text: words, ...(after === null ? {} : { after }) })}><IconEdit /></button>
      )}
    </>
  );
}
