// What one part of the window puts into a session's message box: the browser panel gives a part of a page the person pointed at, the
// composer of that session takes it. It is only laid down there: the person writes to it and sends it. The two are plugins of their own,
// so the shell, which draws both, carries it; what it carries is theirs.
type Take = (part: unknown) => boolean;

const boxes = new Map<string, Take[]>();

/** A session's message box is there: `take` gets what is handed over, and says whether the box has it. */
export function takesHanded(session: string, take: Take): () => void {
  boxes.set(session, [...(boxes.get(session) ?? []), take]);
  return () => {
    const left = (boxes.get(session) ?? []).filter((t) => t !== take);
    if (left.length === 0) boxes.delete(session);
    else boxes.set(session, left);
  };
}

/** Hands `part` to the session's message box, the one that came last; false when none is there or it doesn't take it. */
export const handOver = (session: string, part: unknown): boolean => boxes.get(session)?.at(-1)?.(part) === true;
