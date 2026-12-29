import { safeAsset } from "../links";
import { useState, type ReactNode } from "react";
import type { MessageContext } from "../context";
import { formatTime } from "../format";
import { IconFile, IconImage } from "../icons";
import { S } from "../strings";
import type { Attachment, UserItem } from "../types";
import { CopyButton } from "../parts";
import { actionsFor, MessageActions, useMessageNote } from "./actions";
import { AskedSigns, EditMessage, Versions } from "./asked";
import { DeliveryMark } from "./DeliveryMark";

const TOKEN = /\[(Image|File) #(\d+)\]/g;

/** The user's text with each `[Image #n]` / `[File #n]` it names drawn as a chip. */
function withChips(text: string, attachments: readonly Attachment[]): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    const kind = m[1] === "Image" ? "image" : "file";
    const n = Number(m[2]);
    const found = attachments.find((a) => a.kind === kind && a.n === n);
    if (!found) continue;
    const index = m.index ?? 0;
    out.push(text.slice(last, index));
    out.push(
      <span key={`${kind}${n}@${index}`} className="cl-conv-user__chip" title={found.path}>
        {kind === "image" ? <IconImage /> : <IconFile />}
        {found.name}
      </span>,
    );
    last = index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}

/** The words without the pictures named before or after them: those show above the bubble. One named inside a sentence stays, as a chip. */
export function wordsAlone(text: string, images: readonly Attachment[]): string {
  const known = new Set(images.map((a) => a.n));
  const drop = (m: string, n: string) => (known.has(Number(n)) ? "" : m);
  let out = text;
  for (const edge of [/^\s*\[Image #(\d+)\]\s*/, /\s*\[Image #(\d+)\]\s*$/]) {
    for (let next = out.replace(edge, drop); next !== out; next = out.replace(edge, drop)) out = next;
  }
  return out;
}

export function UserMessage({ item, ctx }: { item: UserItem; ctx: MessageContext }) {
  const attachments = item.attachments ?? [];
  const images = attachments.filter((a) => a.kind === "image");
  const words = wordsAlone(item.text, images);
  const time = formatTime(item.at, ctx.format);
  // Plugins' buttons for the user's own messages (`on: "user"` or `"both"`), when the message is in the log.
  const plugged = item.seq !== undefined ? actionsFor(ctx, "user") : [];
  const [note, setNote] = useMessageNote();
  const [editing, setEditing] = useState(false);
  // Another window can start a turn while this message is being revised. Keep the field and its selection until the person is done.
  if (editing && ctx.actions.onEditMessage !== undefined) return <article className="cl-conv-user" data-kind="user" data-editing="" aria-label={S.you}><EditMessage item={item} ctx={ctx} onDone={() => setEditing(false)} /></article>;
  const files = item.seq !== undefined && ctx.asked?.versions[item.seq]?.files === true;
  return (
    <article className="cl-conv-user" data-kind="user" aria-label={S.you}>
      {images.length > 0 && (
        <div className="cl-conv-user__images" data-count={images.length}>
          {images.map((a) => {
            const src = safeAsset(a.previewUrl);
            const body = src ? (
              <img className="cl-conv-user__thumb" src={src} alt={a.name} decoding="async" />
            ) : (
              <span className="cl-conv-user__chip">
                <IconImage />
                {a.name}
              </span>
            );
            // An attachment opens like any file the conversation names (review: they couldn't be opened).
            const open = ctx.actions.onOpenFile;
            return open ? (
              <button key={a.n} type="button" className="cl-conv-user__open" title={a.path} aria-label={S.openAttachment(a.name)} onClick={() => open(a.path)}>
                {body}
              </button>
            ) : (
              <span key={a.n} className="cl-conv-user__open" title={a.path}>
                {body}
              </span>
            );
          })}
        </div>
      )}
      {(words !== "" || images.length === 0) && <div className="cl-conv-user__bubble">{withChips(words, attachments)}</div>}
      <div className="cl-conv-user__meta" data-always={item.late || undefined}>
        <time dateTime={new Date(item.at).toISOString()}>{time}</time>
        {item.late && <span>{S.arrivedLate}</span>}
        <div className="cl-conv-user__actions">
          <AskedSigns item={item} ctx={ctx} onNote={setNote} onEdit={() => setEditing(true)} />
          {words.trim() !== "" && <CopyButton text={words} label={S.copyMessage} onCopy={ctx.actions.onCopy} />}
          <Versions item={item} ctx={ctx} />
          {plugged.length > 0 && ctx.actions.onMessageAction && <MessageActions actions={plugged} seq={item.seq!} ctx={ctx} onNote={setNote} />}
        </div>
      </div>
      <DeliveryMark delivery={item.delivery} />
      {files && <div className="cl-conv-user__note">{S.versionFiles}</div>}
      {note !== undefined && (
        <div className="cl-conv-user__note" role="status">
          {note}
        </div>
      )}
    </article>
  );
}
