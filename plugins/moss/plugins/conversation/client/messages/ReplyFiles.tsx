import { useMenu } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useState, type MouseEvent } from "react";
import type { MessageContext } from "../context";
import { ReplyBoundary } from "../ReplyBoundary";
import { IconDownload, IconFile, IconImage } from "../icons";
import { safeAsset } from "../links";
import { S } from "../strings";
import type { ReplyFileView } from "../types";

const AGAIN_MS = 20_000;

/** The files a reply showed (`send_file`, or a reply's Markdown pictures): a picture with its preview draws
 *  inline, any other file as a chip with its name — the composer's and the user's bubble chips' look. A click
 *  opens the real file (through `onReplyFile` by its entry, else `onOpenFile` by path); a secondary click
 *  offers "Show in folder". A file that is gone — the host's `stat` says so, or an open found it gone — shows
 *  its name greyed with "not found". One that lies on another environment has the sign that a click gets it from there; while
 *  that one is off, or once the person deleted it from the library, the card says so. */
interface FilesProps { files: readonly ReplyFileView[]; ctx: MessageContext; caption?: string }
export function ReplyFiles(props: FilesProps) {
  const words = [props.caption, ...props.files.map(f => f.name)].filter(Boolean).join("\n");
  return <ReplyBoundary part="pictures" text={words}><DrawFiles {...props} /></ReplyBoundary>;
}

function DrawFiles({ files, ctx, caption }: FilesProps) {
  const menu = useMenu();
  const [gone, setGone] = useState<ReadonlySet<number>>(() => new Set());
  /** What the host last said of each: on which other environment it is, whether that is off, or that it was deleted. */
  const [lies, setLies] = useState<ReadonlyMap<number, { on?: string; state?: "away" | "deleted" }>>(() => new Map());
  const [getting, setGetting] = useState<ReadonlySet<number>>(() => new Set());
  const onReplyFile = ctx.actions.onReplyFile;
  const onOpenFile = ctx.actions.onOpenFile;

  // Whether each listed file is still there, asked once per entry (the host's own door, when it has one).
  useEffect(() => {
    if (onReplyFile === undefined) return;
    let live = true, timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async (which: readonly ReplyFileView[]): Promise<void> => {
      const away = await Promise.all(which.map(async (f) => {
        if (f.seq === undefined || f.state === "missing" || f.state === "refused") return [];
        const r = await Promise.resolve(onReplyFile(f.seq, f.n, "stat")).catch(() => undefined);
        if (!live || r === undefined) return [];
        if (r.exists === false) setGone((was) => new Set(was).add(f.n));
        said(f.n, r);
        return r.state === "away" ? [f] : [];
      }));
      // One whose environment is off is asked after again, so the card changes when that is back.
      if (live && away.flat().length > 0) timer = setTimeout(() => void ask(away.flat()), AGAIN_MS);
    };
    void ask(files);
    return () => {
      live = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [files, onReplyFile]);

  const said = (n: number, r: { on?: string; state?: "away" | "deleted" }) => setLies((was) => new Map(was).set(n, { ...(r.on === undefined ? {} : { on: r.on }), ...(r.state === undefined ? {} : { state: r.state }) }));
  const shut = (f: ReplyFileView) => f.state === "missing" || f.state === "refused" || gone.has(f.n) || lies.get(f.n)?.state === "deleted";
  const markGone = (n: number) => setGone((was) => new Set(was).add(n));

  const act = (f: ReplyFileView, action: "open" | "reveal") => {
    if (shut(f) || getting.has(f.n)) return;
    if (onReplyFile !== undefined && f.seq !== undefined) {
      // Why it can't be opened now (the environment that has it is off) is said under the conversation; only a file that is gone greys.
      setGetting((was) => new Set(was).add(f.n));
      void Promise.resolve(onReplyFile(f.seq, f.n, action)).then((r) => { if (r?.exists === false) markGone(f.n); if (r !== undefined) said(f.n, r); }, () => markGone(f.n))
        .finally(() => setGetting((was) => new Set([...was].filter((n) => n !== f.n))));
      return;
    }
    if (action === "open") onOpenFile?.(f.path ?? f.name);
  };

  const secondary = (f: ReplyFileView) => async (e: MouseEvent) => {
    e.preventDefault();
    if (shut(f)) return;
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
          const isGone = shut(f), { on, state } = lies.get(f.n) ?? {};
          const word = state === "deleted" ? S.fileDeleted : isGone ? `(${S.fileNotFound})` : state === "away" && on !== undefined ? S.fileAway(on) : getting.has(f.n) && on !== undefined ? S.fileGetting : undefined;
          const title = !isGone && state === undefined && on !== undefined ? S.getAttachment(f.name, on) : undefined;
          const src = f.kind === "picture" && !isGone ? safeAsset(f.previewUrl) : undefined;
          const label = (
            <>
              {f.kind === "picture" ? <IconImage /> : <IconFile />}
              <span className="cl-conv-reply__name">{f.name}</span>
              {word !== undefined && <span className="cl-conv-reply__gone">{word}</span>}
              {title !== undefined && word === undefined && <IconDownload />}
            </>
          );
          if (src !== undefined) {
            return (
              <button
                key={f.n}
                type="button"
                className="cl-conv-reply__picture"
                title={title ?? f.path ?? f.name}
                aria-label={title ?? S.openAttachment(f.name)}
                onClick={() => act(f, "open")}
                onContextMenu={secondary(f)}
              >
                <img className="cl-conv-reply__img" src={src} alt={f.name} />
                {title !== undefined && word === undefined && <span className="cl-conv-reply__download" aria-hidden="true"><IconDownload /></span>}
                {word !== undefined && <span className="cl-conv-reply__gone">{word}</span>}
              </button>
            );
          }
          return (
            <button
              key={f.n}
              type="button"
              className="cl-conv-reply__chip"
              data-gone={isGone ? "" : undefined}
              title={title ?? f.path ?? f.name}
              aria-label={title ?? S.openAttachment(f.name)}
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
