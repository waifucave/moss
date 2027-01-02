import { memo, useContext, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import type { Attachment, OpenedReplyFile } from "../../shared/view";
import { ReplyBoundary } from "../../../../../plugins/moss/plugins/conversation/client/ReplyBoundary";
import { bridge } from "../bridge";
import { dragOf, FilePreview } from "../drags";
import { shortName } from "../fileName";
import { usePreview } from "../previews";
import { windowText } from "../window-text";
import { TranscriptLanguage } from "./language";

export function kindOf(name: string): string {
  const ext = /\.([A-Za-z0-9]{1,6})$/.exec(name)?.[1]?.toLowerCase();
  if (ext === undefined) return windowText("moss.bots.dynamic.file");
  if (["png", "jpg", "jpeg", "gif", "webp", "heic"].includes(ext)) return windowText("moss.bots.dynamic.image");
  return ext.toUpperCase();
}

/** Photos side by side to swipe through, each a card on a bubble's ground: the photo, and its words right under it. The row runs on to both
 *  edges of the page, so a card is only cut where the page ends. */
function PhotoTrack({ children }: { children: ReactNode }) {
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = strip.current, page = el?.closest<HTMLElement>(".messages, .file-talk"), at = el?.parentElement;
    if (!el || !page || !at || typeof ResizeObserver !== "function") return;
    const lay = (): void => {
      const p = page.getBoundingClientRect(), a = at.getBoundingClientRect();
      if (a.width === 0) return;
      el.style.setProperty("--before", `${Math.max(0, a.left - p.left)}px`);
      el.style.setProperty("--after", `${Math.max(0, p.right - a.right)}px`);
      el.style.setProperty("--room", `${a.width}px`);
      // The last card comes to rest at the end of the conversation's column.
      const column = at.closest(".messages__block")?.getBoundingClientRect() ?? a;
      el.style.setProperty("--rest", `${Math.max(0, p.right - column.right)}px`);
    };
    lay();
    const seen = new ResizeObserver(lay);
    // The page's own size: its column can stay as wide as it is while the page around it changes.
    seen.observe(page, { box: "border-box" });
    seen.observe(at);
    return () => seen.disconnect();
  }, []);
  /** A mouse has no swipe of its own: it pulls the row. Up or down it takes the photo out of it (`dragOf`). */
  const pull = useRef<{ x: number; y: number; left: number; moved: boolean; sideways: boolean } | undefined>(undefined);
  return <div className="basic-photos" role="group" aria-label={windowText("moss.bots.photos")}>
    <div className="basic-photos__track" ref={strip}
      onPointerDown={e => { if (e.pointerType === "mouse" && e.button === 0) pull.current = { x: e.clientX, y: e.clientY, left: e.currentTarget.scrollLeft, moved: false, sideways: true }; }}
      onPointerMove={e => {
        const p = pull.current;
        if (p === undefined) return;
        if (!p.moved) p.sideways = Math.abs(e.clientX - p.x) >= Math.abs(e.clientY - p.y);
        if (!p.moved && (Math.abs(e.clientX - p.x) < 5 || !p.sideways)) return;
        if (!p.moved) { p.moved = true; e.currentTarget.setPointerCapture(e.pointerId); e.currentTarget.dataset.pulled = ""; }
        e.currentTarget.scrollLeft = p.left - (e.clientX - p.x);
      }}
      onDragStartCapture={e => { if (pull.current?.sideways === true && e.currentTarget.scrollWidth > e.currentTarget.clientWidth) { e.preventDefault(); e.stopPropagation(); } else pull.current = undefined; }}
      onPointerUp={e => { const el = e.currentTarget, p = pull.current; delete el.dataset.pulled; if (p?.moved !== true) pull.current = undefined; }}
      onPointerCancel={e => { delete e.currentTarget.dataset.pulled; pull.current = undefined; }}
      onClickCapture={e => { if (pull.current?.moved === true) { e.preventDefault(); e.stopPropagation(); } pull.current = undefined; }}>
      {children}
    </div>
  </div>;
}

/** The photo itself: the small one it came with, else the library's. Its place stays where there is none. */
function PhotoOf({ file }: { file: Attachment }) {
  const kept = file.preview === undefined && file.kept !== undefined && bridge().libraryPreview !== undefined;
  const look = usePreview({ ...(file.preview !== undefined ? { preview: file.preview } : {}), ...(kept ? { library: `k.${file.kept}` } : {}) });
  if (look?.picture !== undefined) return <img alt="" src={look.picture} draggable={false} />;
  return <span className="basic-photos__none">{kept && look === undefined ? null : windowText("moss.bots.photoUnavailable")}</span>;
}

/** The files a bot's reply showed (`send_file`, or its Markdown pictures): a picture with its preview inline, any
 *  other file as a chip. A click opens the real file through the engine's door (by entry); a secondary click
 *  offers "Show in folder". A file that is gone — the door's `stat` says so, or an open found it gone — shows its
 *  name greyed with "not found". One on another environment has the sign that a click gets it from there; the card says when that one
 *  is off, and when the person deleted the file from the library. Two pictures or more are one row to swipe through, the other files under it. */
type FileProps = { files: readonly Attachment[]; bot: string; seq?: number; caption?: string; /** Its pictures are a row even if there is one: a bot's `photos` block. */ row?: boolean };
export function BotReplyFiles(props: FileProps) {
  const words = [props.caption, ...props.files.map(f => f.name)].filter(Boolean).join("\n");
  return <ReplyBoundary part="pictures" text={words}><DrawFiles {...props} /></ReplyBoundary>;
}

const DrawFiles = memo(function DrawFiles(props: FileProps) {
  useContext(TranscriptLanguage);
  // (Pictures of a message with more files than one event holds stand together: each has its own `seq`.)
  const files = props.files.map((f) => (f.seq !== undefined || props.seq === undefined ? f : { ...f, seq: props.seq }));
  const pictures = files.filter((f) => f.kind === "image"), row = pictures.length > 1 || props.row === true;
  const keyOf = (f: Attachment): string => `${f.seq ?? ""}:${f.n ?? ""}`;
  const drag = (f: Attachment) => dragOf({ ...f, bot: props.bot });
  const open = bridge().openReplyFile;
  const preview = useContext(FilePreview);
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
  const [lies, setLies] = useState<ReadonlyMap<string, Pick<OpenedReplyFile, "on" | "state">>>(() => new Map());
  const [getting, setGetting] = useState<ReadonlySet<string>>(() => new Set());
  const [why, setWhy] = useState<string | undefined>(undefined);
  const said = (n: string, r: OpenedReplyFile) => setLies((was) => new Map(was).set(n, { ...(r.on === undefined ? {} : { on: r.on }), ...(r.state === undefined ? {} : { state: r.state }) }));
  const [menu, setMenu] = useState<{ x: number; y: number; f: Attachment } | undefined>(undefined);
  const key = files.map((f) => `${keyOf(f)}:${f.name}`).join("|");
  useEffect(() => {
    if (open === undefined) return;
    let live = true, timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async (which: readonly Attachment[]): Promise<void> => {
      const away = (await Promise.all(which.map(async (f) => {
        const n = keyOf(f), r = await open(props.bot, f.seq!, f.n!, "stat").catch(() => undefined);
        if (!live || r?.ok !== true) return [];
        if (r.exists === false) setGone((was) => new Set(was).add(n));
        said(n, r);
        return r.state === "away" ? [f] : [];
      }))).flat();
      // One whose environment is off is asked after again, so the card changes when that is back.
      if (live && away.length > 0) timer = setTimeout(() => void ask(away), 20_000);
    };
    void ask(files.filter((f) => f.n !== undefined && f.seq !== undefined));
    return () => {
      live = false;
      if (timer !== undefined) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, props.bot, props.seq]);
  const act = (f: Attachment, action: "open" | "reveal") => {
    const n = keyOf(f);
    if (open === undefined || f.seq === undefined || f.n === undefined || getting.has(n)) return;
    setWhy(undefined);
    setGetting((was) => new Set(was).add(n));
    void open(props.bot, f.seq, f.n, action).then((r) => {
      // Why it can't be had now is said; only a file that is gone greys.
      if (r.why !== undefined) setWhy(r.why);
      else if (!r.ok || r.exists === false) setGone((was) => new Set(was).add(n));
      said(n, r);
    }).catch(() => setGone((was) => new Set(was).add(n))).finally(() => setGetting((was) => new Set([...was].filter((x) => x !== n))));
  };
  /** How a file stands now, and what a press on it does. */
  const standing = (f: Attachment) => {
    const n = keyOf(f), { on, state } = lies.get(n) ?? {};
    const isGone = gone.has(n) || f.state === "missing" || f.state === "refused" || state === "deleted";
    const elsewhere = !isGone && state === undefined && on !== undefined;
    const word = state === "deleted" ? windowText("moss.bots.dynamic.deleted") : isGone ? windowText("moss.bots.dynamic.missing") : state === "away" && on !== undefined ? windowText("moss.bots.dynamic.away", { on }) : elsewhere && getting.has(n) ? windowText("moss.bots.dynamic.getting") : undefined;
    const name = f.title ?? (f.name === "" ? windowText("moss.bots.dynamic.photo") : f.name);
    const does = elsewhere ? windowText("moss.bots.dynamic.getFile", { file: name, on }) : windowText("moss.bots.named.openNamed", { name });
    const common = {
      // Beside the conversation where there is room for it; its own app is one press further.
      onClick: () => (preview !== undefined ? preview(f) : act(f, "open" as const)),
      onContextMenu: (e: MouseEvent) => {
        e.preventDefault();
        if (f.n !== undefined && !isGone) setMenu({ x: e.clientX, y: e.clientY, f });
      },
    };
    return { isGone, elsewhere, word, does, common };
  };
  const download = <span className="reply-files__download" aria-hidden="true"><MossIcon name="download" size={18} /></span>;
  /** The words of its own under a file, where the bot gave it any. */
  const words = (f: Attachment, word?: string): ReactNode => f.title === undefined && f.caption === undefined && word === undefined ? null
    : <span className="basic-photos__words">{f.title}{f.caption !== undefined && <small>{f.caption}</small>}{word !== undefined && <small>{word}</small>}</span>;
  return (
    <div className="reply-files" data-reply-files>
      {props.caption !== undefined && <div className="reply-files__caption">{props.caption}</div>}
      {row && <PhotoTrack>
        {pictures.map((f, i) => {
          const { isGone, elsewhere, word, does, common } = standing(f), there = f.n !== undefined;
          return <button className="basic-photos__open" type="button" key={there ? keyOf(f) : `none-${i}`} title={elsewhere ? does : f.name || undefined} disabled={isGone}
            aria-label={[windowText("moss.bots.named.inRow", { name: does, n: i + 1, count: pictures.length }), f.caption, word].filter(Boolean).join(", ")} {...common} {...(there && !isGone ? drag(f) : {})}>
            <PhotoOf file={f} />
            {there && elsewhere && word === undefined && download}
            {words(f, there ? word : undefined)}
          </button>;
        })}
      </PhotoTrack>}
      {files.length > (row ? pictures.length : 0) && <div className="reply-files__row">
        {files.filter((f) => !row || f.kind !== "image").map((f) => {
          const { isGone, elsewhere, word, does, common } = standing(f);
          return f.preview !== undefined && f.kind === "image" && !isGone ? (
            <button key={keyOf(f)} type="button" className="reply-files__picture" title={elsewhere ? does : f.name} aria-label={[does, f.caption].filter(Boolean).join(", ")} {...common} {...drag(f)}>
              <img className="reply-files__img" src={f.preview} alt={f.name} draggable={false} />
              {elsewhere && word === undefined && download}
              {f.title !== undefined && <span className="reply-files__word">{f.title}</span>}
              {f.caption !== undefined && <span className="reply-files__word">{f.caption}</span>}
              {word !== undefined && <span className="reply-files__word">{word}</span>}
            </button>
          ) : (
            <button key={keyOf(f)} type="button" className="reply-files__chip attachment" data-attachment={f.kind} data-file={`f${f.n}`} data-n={isGone ? undefined : f.n} data-seq={f.seq} data-gone={isGone || undefined} title={elsewhere ? does : f.name} aria-label={does} disabled={isGone} {...common} {...drag(f)}>
              <span className="attachment__icon" aria-hidden="true">
                <MossIcon name="file" size={20} />
              </span>
              <span className="attachment__text">
                <span className="attachment__name" dir="auto">{f.title ?? (word === undefined ? shortName(f.name) : f.name)}</span>
                <span className="attachment__kind">{word ?? f.caption ?? kindOf(f.name)}</span>
              </span>
              {elsewhere && word === undefined && <span className="reply-files__get" aria-hidden="true"><MossIcon name="download" size={16} /></span>}
            </button>
          );
        })}
      </div>}
      {why !== undefined && <div className="reply-files__word" role="status">{why}</div>}
      {menu !== undefined && (
        <>
          <div className="reply-files__backdrop" onClick={() => setMenu(undefined)} />
          <div className="reply-files__menu" style={{ left: menu.x, top: menu.y }} role="menu">
            <button type="button" onClick={() => { act(menu.f, "reveal"); setMenu(undefined); }}>{windowText("moss.bots.showInFolder")}</button>
          </div>
        </>
      )}
    </div>
  );
});

