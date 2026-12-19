import type { MessageContext } from "../context";
import type { FilesItem } from "../types";
import { ReplyFiles } from "./ReplyFiles";

/** The files one `send_file` call showed, at the call's place: its caption (when it gave one) over the same
 *  pictures and chips a reply's files draw. */
export function FilesMessage({ item, ctx }: { item: FilesItem; ctx: MessageContext }) {
  return (
    <article className="cl-conv-files" data-kind="files" aria-label={item.caption ?? item.files[0]?.name ?? ""}>
      <ReplyFiles files={item.files} ctx={ctx} caption={item.caption} />
    </article>
  );
}
