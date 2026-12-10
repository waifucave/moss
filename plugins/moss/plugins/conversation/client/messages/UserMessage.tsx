import { safeAsset } from "../links";
import type { ReactNode } from "react";
import type { MessageContext } from "../context";
import { formatTime } from "../format";
import { IconFile, IconImage } from "../icons";
import { S } from "../strings";
import type { Attachment, UserItem } from "../types";
import { actionsFor, MessageActions, useMessageNote } from "./actions";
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

export function UserMessage({ item, ctx }: { item: UserItem; ctx: MessageContext }) {
  const attachments = item.attachments ?? [];
  const images = attachments.filter((a) => a.kind === "image");
  const otherDevice = item.device !== undefined && item.device.id !== ctx.device?.id;
  const time = formatTime(item.at, ctx.format);
  // Plugins' buttons for the user's own messages (`on: "user"` or `"both"`), when the message is in the log.
  const plugged = item.seq !== undefined ? actionsFor(ctx, "user") : [];
  const [note, setNote] = useMessageNote();
  return (
    <article className="cl-conv-user" data-kind="user" aria-label={S.you}>
      {images.length > 0 && (
        <div className="cl-conv-user__images">
          {images.map((a) => {
            const src = safeAsset(a.previewUrl);
            const body = src ? (
              <img className="cl-conv-user__thumb" src={src} alt={a.name} />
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
      <div className="cl-conv-user__bubble">{withChips(item.text, attachments)}</div>
      <div className="cl-conv-user__meta" data-always={otherDevice || item.late || undefined}>
        <time dateTime={new Date(item.at).toISOString()}>{time}</time>
        {otherDevice && <span>{S.fromDevice(item.device?.name ?? "")}</span>}
        {item.late && <span>{S.arrivedLate}</span>}
      </div>
      <DeliveryMark delivery={item.delivery} />
      {plugged.length > 0 && ctx.actions.onMessageAction && (
        <div className="cl-conv-user__actions">
          <MessageActions actions={plugged} seq={item.seq!} ctx={ctx} onNote={setNote} />
        </div>
      )}
      {note !== undefined && (
        <div className="cl-conv-user__note" role="status">
          {note}
        </div>
      )}
    </article>
  );
}
