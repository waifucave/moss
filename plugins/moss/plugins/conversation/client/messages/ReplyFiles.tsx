import { useMenu } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useState, type MouseEvent } from "react";
import type { MessageContext } from "../context";
import { IconFile, IconImage } from "../icons";
import { safeAsset } from "../links";
import { S } from "../strings";
import type { ReplyFileView } from "../types";

/** The files a reply showed (`send_file`, or a reply's Markdown pictures): a picture with its preview draws
 *  inline, any other file as a chip with its name — the composer's and the user's bubble chips' look. A click
 *  opens the real file (through `onReplyFile` by its entry, else `onOpenFile` by path); a secondary click
 *  offers "Show in folder". A file that is gone — the host's `stat` says so, or an open found it gone — shows
 *  its name greyed with "not found". */
export function ReplyFiles({ files, ctx, caption }: { files: readonly ReplyFileView[]; ctx: MessageContext; caption?: string }) {
  const menu = useMenu();
  const [gone, setGone] = useState<ReadonlySet<number>>(() => new Set());
  const onReplyFile = ctx.actions.onReplyFile;
  const onOpenFile = ctx.actions.onOpenFile;

  // Whether each listed file is still there, asked once per entry (the host's own door, when it has one).
  useEffect(() => {
    if (onReplyFile === undefined) return;
    let live = true;
    for (const f of files) {
      if (f.seq === undefined || f.state === "missing" || f.state === "refused") continue;
      void Promise.resolve(onReplyFile(f.seq, f.n, "stat"))
        .then((r) => {
          if (live && r !== undefined && r.exists === false) setGone((was) => new Set(was).add(f.n));
        })
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
  }, [files, onReplyFile]);

  const markGone = (n: number) => setGone((was) => new Set(was).add(n));

  const act = (f: ReplyFileView, action: "open" | "reveal") => {
    if (f.state === "missing" || f.state === "refused" || gone.has(f.n)) return;
    if (onReplyFile !== undefined && f.seq !== undefined) {
      // Why it can't be opened now (the environment that has it is off) is said under the conversation; only a file that is gone greys.
      void Promise.resolve(onReplyFile(f.seq, f.n, action)).then((r) => { if (r?.exists === false) markGone(f.n); }, () => markGone(f.n));
      return;
    }
    if (action === "open") onOpenFile?.(f.path ?? f.name);
  };

  const secondary = (f: ReplyFileView) => async (e: MouseEvent) => {
    e.preventDefault();
    if (f.state === "missing" || f.state === "refused" || gone.has(f.n)) return;
    let pick: string | null = null;
    try {
      pick = await menu([{ id: "reveal", label: S.showInFolder }], { x: e.clientX, y: e.clientY });
    } catch {
      pick = "reveal";
    }
    if (pick === "reveal") act(f, "reveal");
  };

  if (files.length === 0) return null;
  return (
    <div className="cl-conv-reply__files" data-reply-files="">
      {caption !== undefined && caption !== "" && <div className="cl-conv-reply__caption">{caption}</div>}
      <div className="cl-conv-reply__row">
        {files.map((f) => {
          const isGone = gone.has(f.n) || f.state === "missing" || f.state === "refused";
          const src = f.kind === "picture" && !isGone ? safeAsset(f.previewUrl) : undefined;
          const label = (
            <>
              {f.kind === "picture" ? <IconImage /> : <IconFile />}
              <span className="cl-conv-reply__name">{f.name}</span>
              {isGone && <span className="cl-conv-reply__gone">({S.fileNotFound})</span>}
            </>
          );
          if (src !== undefined) {
            return (
              <button
                key={f.n}
                type="button"
                className="cl-conv-reply__picture"
                title={f.path ?? f.name}
                aria-label={S.openAttachment(f.name)}
                onClick={() => act(f, "open")}
                onContextMenu={secondary(f)}
              >
                <img className="cl-conv-reply__img" src={src} alt={f.name} />
              </button>
            );
          }
          return (
            <button
              key={f.n}
              type="button"
              className="cl-conv-reply__chip"
              data-gone={isGone ? "" : undefined}
              title={f.path ?? f.name}
              aria-label={S.openAttachment(f.name)}
              disabled={isGone}
              onClick={() => act(f, "open")}
              onContextMenu={secondary(f)}
            >
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
