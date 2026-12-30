// The diff panel, a code session's only: its changes (lane D's), base against the working tree, one
// row per file with its counts, opening to its hunks in a unified or a split layout. It fills `panel`
// keyed `diff`; `DiffTitle` and `DiffLayoutSwitch` go in the panel's header. Hidden characters (bidi
// controls, zero-width ones, tags, variation selectors) show as visible marks in names and lines, and a
// file holding any says so.
import { coloured } from "@waifucave/moss-plugin-sdk/code-colours";
import { copyText, notCopied, MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { ChoiceMenu, type MenuSection } from "@waifucave/moss-plugin-sdk/choice-menu";
import { createContext, Fragment, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { gapsOf, type Gap } from "./gaps";
import { hasHidden, ShowHidden } from "./hidden";
import { splitRows } from "./split";
import { S } from "./strings";
import type { DiffFile, DiffHunk, DiffLayout, DiffPanelProps, DiffTitleProps } from "./types";

const Chevron = ({ open }: { open: boolean }) =>
  <MossIcon name={open ? "chevron-down" : "chevron-right"} className="cl-diff-icon" size={14} />;
const OpenIcon = () => <MossIcon name="open" className="cl-diff-icon" size={16} />;
const MoreIcon = () => <MossIcon name="more" className="cl-diff-icon" size={16} />;
const CODE = /\.(c|cc|cpp|cs|css|go|h|html|java|js|json|jsx|kt|m|mjs|php|py|rb|rs|sh|sql|swift|toml|ts|tsx|yaml|yml)$/i;
const KindIcon = ({ path }: { path: string }) =>
  <MossIcon name={CODE.test(path) ? "file-code" : "file"} className="cl-diff-icon cl-diff-file__kind" size={14} />;

/** Whether any of a file's lines, or its names, hold a hidden character. */
export function fileHasHidden(file: DiffFile): boolean {
  return hasHidden(file.path) || (file.from !== undefined && hasHidden(file.from)) || (file.hunks ?? []).some((h) => h.lines.some((l) => hasHidden(l.text)));
}

/** A button that opens a menu under it, at its end. */
function MenuButton({ label, title, icon, sections, className = "cl-diff-tool" }: { label: string; title: string; icon: ReactNode; sections: MenuSection[]; className?: string }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  return (
    <span className="cl-diff-with">
      <button ref={button} type="button" className={className} aria-label={label} title={title} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>{icon}</button>
      {open && <span className="cl-diff-menu"><ChoiceMenu label={label} side="end" place="below" opener={button} onClose={close} sections={sections} /></span>}
    </span>
  );
}

export function DiffTitle({ base, bases, onBase, target, targets, onTarget, what }: DiffTitleProps) {
  return (
    <div className="cl-diff-title" aria-label={S.compare(base, target)} title={what}>
      {bases && bases.length > 1 && onBase ? (
        <select className="cl-diff-title__select cl-diff-title__base" aria-label={S.base} value={base} onChange={(e) => onBase(e.target.value)}>
          {[...new Set([base, ...bases])].map((b) => (
            <option key={b} value={b}>
              {b}
            </option>
          ))}
        </select>
      ) : (
        <span className="cl-diff-title__base">{base}</span>
      )}
      <span className="cl-diff-title__arrow" aria-hidden="true">
        <MossIcon name="arrow-right" size={14} />
      </span>
      {targets && targets.length > 0 && onTarget ? (
        <span className="cl-diff-title__pick">
        <select className="cl-diff-title__select" aria-label={S.target} value={target} onChange={(e) => onTarget(e.target.value)}>
          {[target, ...targets.filter((t) => t !== target)].map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <MossIcon name="chevron-down" className="cl-diff-icon cl-diff-title__more" size={14} />
        </span>
      ) : (
        <span className="cl-diff-title__target">{target}</span>
      )}
    </div>
  );
}

/** The head's title, once one turn's changes were asked for: what the panel shows, and in its menu the other. */
export function DiffShows({ whole, onChange }: { whole: boolean; onChange: (whole: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  return (
    <span className="cl-diff-with">
      <button ref={button} type="button" className="cl-diff-shows" title={whole ? S.whatLong : S.turnLong} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {whole ? S.showSession : S.showTurn}
        <MossIcon name="chevron-down" className="cl-diff-icon" size={14} />
      </button>
      {open && <span className="cl-diff-menu" data-start=""><ChoiceMenu label={S.shows} side="start" place="below" opener={button} onClose={close} sections={[{ items: [true, false].map((w) => (
        { id: w ? "session" : "turn", label: w ? S.showSession : S.showTurn, checked: whole === w, onPick: () => onChange(w) })) }]} /></span>}
    </span>
  );
}

export function DiffLayoutSwitch({ layout, onChange }: { layout: DiffLayout; onChange: (layout: DiffLayout) => void }) {
  return (
    <MenuButton label={S.layout} title={S.menu} icon={<MoreIcon />} sections={[{ items: (["unified", "split"] as const).map((l) => (
      { id: l, label: l === "unified" ? S.unified : S.split, checked: layout === l, onPick: () => onChange(l) })) }]} />
  );
}

/** The changed files in a menu: a pick goes to one. */
export function DiffFiles({ files, onPick }: { files: readonly DiffFile[]; onPick: (path: string) => void }) {
  if (files.length === 0) return null;
  return (
    <MenuButton label={S.files} title={S.files} icon={<MossIcon name="list" className="cl-diff-icon" size={16} />} sections={[{ items: files.map((f) => (
      { id: f.path, label: f.path.slice(f.path.lastIndexOf("/") + 1), action: true, value: [f.added > 0 ? `+${f.added}` : "", f.removed > 0 ? `−${f.removed}` : ""].filter(Boolean).join(" "), onPick: () => onPick(f.path) })) }]} />
  );
}

/** The file's language, by its ending: what its lines are coloured as. */
const Language = createContext<string | undefined>(undefined);
/** A line's text in its language's colours; one that holds a hidden character is drawn with that marked, and nothing else. */
function Text({ text }: { text: string }) {
  const language = useContext(Language);
  return hasHidden(text) ? <ShowHidden text={text} /> : <>{coloured(text, language) ?? text}</>;
}

function Num({ value }: { value: number | undefined }) {
  return <span className="cl-diff-line__num">{value ?? ""}</span>;
}

function Unified({ hunk, parted = false }: { hunk: DiffHunk; /** The row over it says what was left out: its own heading would say it twice. */ parted?: boolean }) {
  return (
    <>
      {hunk.header !== "" && !parted && (
        <div className="cl-diff-hunk">
          <ShowHidden text={hunk.header} />
        </div>
      )}
      {hunk.lines.map((line, i) => (
        <div key={i} className="cl-diff-line" data-kind={line.kind}>
          <Num value={line.old} />
          <Num value={line.new} />
          <span className="cl-diff-line__mark" aria-hidden="true">
            {line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
          </span>
          <span className="cl-diff-line__text">
            <Text text={line.text} />
          </span>
        </div>
      ))}
    </>
  );
}

function Split({ hunk, parted = false }: { hunk: DiffHunk; parted?: boolean }) {
  return (
    <>
      {hunk.header !== "" && !parted && (
        <div className="cl-diff-hunk">
          <ShowHidden text={hunk.header} />
        </div>
      )}
      {splitRows(hunk.lines).map((row, i) => (
        <div key={i} className="cl-diff-split">
          <div className="cl-diff-line" data-kind={row.left ? row.left.kind : "empty"}>
            <Num value={row.left?.old} />
            <span className="cl-diff-line__text">
              <Text text={row.left?.text ?? ""} />
            </span>
          </div>
          <div className="cl-diff-line" data-kind={row.right ? row.right.kind : "empty"}>
            <Num value={row.right?.new} />
            <span className="cl-diff-line__text">
              <Text text={row.right?.text ?? ""} />
            </span>
          </div>
        </div>
      ))}
    </>
  );
}

/** The unchanged lines a diff leaves out at one place: a row that unfolds them, and what it unfolded. */
function Unfold({ gap, path, layout, readLines }: { gap: Gap; path: string; layout: DiffLayout; readLines: NonNullable<DiffPanelProps["readLines"]> }) {
  const [lines, setLines] = useState<string[]>([]);
  const [total, setTotal] = useState<number | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  // Nothing more to show here, whatever the diff said: the file changed since, or can't be read.
  const [over, setOver] = useState(false);
  const from = gap.from + lines.length;
  const to = gap.to ?? total;
  const left = to === undefined ? undefined : to - from + 1;
  const more = () => {
    setBusy(true);
    readLines(path, from, Math.min(to ?? Number.MAX_SAFE_INTEGER, from + 999)).then(
      (r) => {
        setLines((had) => [...had, ...r.lines]);
        setTotal(r.total);
        if (r.lines.length === 0) setOver(true);
      },
      () => setOver(true),
    ).finally(() => setBusy(false));
  };
  const shown: DiffHunk = { header: "", lines: lines.map((text, i) => ({ kind: "context", old: gap.from + i + gap.shift, new: gap.from + i, text })) };
  const done = over || (left !== undefined && left <= 0);
  return (
    <>
      {lines.length > 0 && (layout === "split" ? <Split hunk={shown} /> : <Unified hunk={shown} />)}
      {!done && (
        <button type="button" className="cl-diff-unfold" disabled={busy} onClick={more}>
          <MossIcon name={gap.to === undefined ? "chevron-down" : "chevron-up"} className="cl-diff-icon" size={14} />
          {left === undefined ? S.rest : S.more(left)}
        </button>
      )}
    </>
  );
}

function FileRow({ file, open, onToggle, layout, onOpenFile, onSeen, readLines }: { file: DiffFile; open: boolean; onToggle: () => void; layout: DiffLayout } & Pick<DiffPanelProps, "onOpenFile" | "onSeen" | "readLines">) {
  const [why, setWhy] = useState<string | undefined>(undefined);
  const slash = file.path.lastIndexOf("/");
  const name = file.path.slice(slash + 1);
  const folder = slash > 0 ? file.path.slice(0, slash) : "";
  const canOpen = !file.tooLarge && !file.binary && (file.hunks?.length ?? 0) > 0;
  const hidden = fileHasHidden(file);
  const gaps = open && canOpen && readLines ? gapsOf(file) : undefined;
  const unfold = (gap: Gap | undefined) => gap && readLines && <Unfold gap={gap} path={file.path} layout={layout} readLines={readLines} />;
  return (
    <li className="cl-diff-file" data-path={file.path} data-status={file.status} data-open={open || undefined} data-seen={file.seen || undefined}>
      <div className="cl-diff-file__row">
        <button
          type="button"
          className="cl-diff-file__toggle"
          aria-expanded={canOpen ? open : undefined}
          disabled={!canOpen}
          aria-label={`${canOpen ? (open ? S.fold(file.path) : S.unfold(file.path)) : file.path}, ${S.status[file.status]}, ${S.stat(file.added, file.removed)}${hidden ? `, ${S.hiddenWarning}` : ""}`}
          onClick={onToggle}
        >
          <Chevron open={open} />
          <KindIcon path={file.path} />
          <span className="cl-diff-file__name">
            <ShowHidden text={name} />
          </span>
          <span className="cl-diff-file__folder">
            <ShowHidden text={folder} />
          </span>
          {file.from && (
            <span className="cl-diff-file__note">
              <ShowHidden text={S.renamed(file.from)} />
            </span>
          )}
          {hidden && <span className="cl-diff-file__warning">{S.hiddenWarning}</span>}
          {file.tooLarge && <span className="cl-diff-file__note">{S.tooLarge}</span>}
          {file.note && <span className="cl-diff-file__note">{file.note}</span>}
          {file.binary && <span className="cl-diff-file__note">{S.binary}</span>}
          <span className="cl-diff-file__push" />
          {file.added > 0 && <span className="cl-diff-file__added">+{file.added}</span>}
          {file.removed > 0 && <span className="cl-diff-file__removed">−{file.removed}</span>}
        </button>
        {onSeen && file.mark !== undefined && (
          <button type="button" className="cl-diff-file__open cl-diff-file__seen" aria-pressed={file.seen === true} aria-label={S.markSeen(file.path, file.seen === true)} title={S.seen} onClick={() => onSeen(file, file.seen !== true)}>
            <span className="cl-diff-file__circle" aria-hidden="true">{file.seen === true && <MossIcon name="check" className="cl-diff-icon" size={12} />}</span>
          </button>
        )}
        {onOpenFile && file.status !== "deleted" && (
          <button type="button" className="cl-diff-file__open" aria-label={S.open(file.path)} title={S.open(file.path)} onClick={() => onOpenFile(file.path)}>
            <OpenIcon />
          </button>
        )}
        {onOpenFile && file.status === "deleted" && <span className="cl-diff-file__room" aria-hidden="true" />}
        <MenuButton label={S.fileMenu(file.path)} title={S.menu} className="cl-diff-file__open" icon={<MoreIcon />} sections={[{ items: [
          ...(onOpenFile && file.status !== "deleted" ? [{ id: "open", label: S.openFile, action: true, onPick: () => onOpenFile(file.path) }] : []),
          ...(onSeen && file.mark !== undefined ? [{ id: "seen", label: file.seen === true ? S.notSeen : S.asSeen, action: true, onPick: () => onSeen(file, file.seen !== true) }] : []),
          { id: "copy", label: S.copyPath, action: true, onPick: () => void copyText(file.path).then((ok) => setWhy(ok ? undefined : notCopied())) },
        ] }]} />
      </div>
      {why !== undefined && <div className="cl-diff__notice" role="alert">{why}</div>}
      {open && canOpen && (
        // Another edit of the file draws it anew: what was unfolded was of the file before.
        <Language.Provider key={file.mark} value={/\.([a-z0-9+]+)$/i.exec(name)?.[1]}>
        <div className="cl-diff-file__body" data-layout={layout}>
          {file.hunks!.map((hunk, i) => (
            <Fragment key={i}>
              {unfold(gaps?.[i])}
              {gaps === undefined && i > 0 && hunk.header === "" && <div className="cl-diff-part" aria-hidden="true" />}
              {layout === "split" ? <Split hunk={hunk} parted={gaps !== undefined} /> : <Unified hunk={hunk} parted={gaps !== undefined} />}
            </Fragment>
          ))}
          {unfold(gaps?.[file.hunks!.length])}
        </div>
        </Language.Provider>
      )}
    </li>
  );
}

export function DiffPanel({ files, layout, initialOpen, inSight, goTo, without, onOpenFile, onSeen, readLines, notice }: DiffPanelProps) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(initialOpen ?? []));
  const toggle = (path: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (inSight === undefined) return;
    const row = [...(list.current?.querySelectorAll<HTMLElement>("[data-path]") ?? [])].find((r) => r.dataset.path === inSight);
    row?.scrollIntoView?.({ block: "start" });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (goTo === undefined) return;
    setOpen((prev) => new Set(prev).add(goTo.path));
    [...(list.current?.querySelectorAll<HTMLElement>("[data-path]") ?? [])].find((r) => r.dataset.path === goTo.path)?.scrollIntoView?.({ block: "start" });
  }, [goTo]);
  return (
    <div className="cl-diff" ref={list}>
      {without && <div className="cl-diff__notice" role="status">{without}</div>}
      {notice && <div className="cl-diff__notice">{notice}</div>}
      {files.length === 0 ? (
        <div className="cl-diff__empty">{S.none}</div>
      ) : (
        <ul className="cl-diff__files" aria-label={S.files}>
          {files.map((file) => (
            <FileRow key={file.path} file={file} open={open.has(file.path)} onToggle={() => toggle(file.path)} layout={layout} onOpenFile={onOpenFile}
              // Seen, it folds; the next one is what is left to look at.
              onSeen={onSeen && ((f, seen) => { if (seen && open.has(f.path)) toggle(f.path); onSeen(f, seen); })} readLines={readLines} />
          ))}
        </ul>
      )}
    </div>
  );
}
