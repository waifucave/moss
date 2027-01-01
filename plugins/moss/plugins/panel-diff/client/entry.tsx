// The changes on the runtime: the `panel` entry keyed `diff`, for coding sessions only (`when.session: "coding"`). It
// reads the session's diff from the core (`session.diff`: its branch against the one it left, or what the person picks in
// the header row; read only and bounded, from the computer that runs the session), and again as the session's changes move.
// A refusal shows as a line saying why, and an empty list as "No changes" with the core's notice (not a repository, another
// computer that can't be reached). Asked for from the transcript, it shows what those very steps changed instead, as each edit
// was made (`session.turnChanges`), with the way over to the session's; where nothing of them is kept, the session's at once.
import { errorWords, saidWords, useCore, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { DiffFiles, DiffLayoutSwitch, DiffPanel, DiffShows, DiffTitle } from "./DiffPanel";
import { S } from "./strings";
import { turnFiles, type KeptEdit, type MadeEdit } from "./turn";
import type { DiffFile, DiffLayout } from "./types";

const SLOW_READ_MS = 700;
/** Nothing for the moment a read usually takes, then a word: a large repository, or an environment far away. */
function Reading(): ReactNode {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const t = setTimeout(() => setSlow(true), SLOW_READ_MS); return () => clearTimeout(t); }, []);
  return slow ? <div className="cl-diff"><div className="cl-diff__empty" role="status">{S.reading}</div></div> : null;
}

export interface DiffEntryProps {
  session?: string;
  header?: HTMLElement | null;
  onOpenFile?: (path: string) => void;
  /** Files asked for from the transcript, by their paths in the session's folder: they stand open, `file` (or the topmost of them) in sight.
   *  `made`: their edits one by one, by the calls that made them. `n` counts the asks, so the same ones can be asked for again. */
  openChanges?: { files: string[]; file?: string; made?: readonly MadeEdit[]; n: number };
}

/** The most calls one read names. */
const CALLS_MAX = 500;

/** The most of the files asked for that open at once. */
const OPENED_MAX = 10;

function Header({ slot, children }: { slot: HTMLElement | null | undefined; children: ReactNode }) {
  return slot ? createPortal(<div className="cl-panel__head-own">{children}</div>, slot) : null;
}

export function DiffEntry({ props }: { props: DiffEntryProps }) {
  // Two sessions can both have Changes in front. Their comparison, pending reads and selected
  // paths belong to different folders even though the window reuses the panel slot.
  return <SessionDiff key={props.session} props={props} />;
}

function SessionDiff({ props }: { props: DiffEntryProps }) {
  const core = useCore();
  const api = usePluginApi();
  const [layout, setLayout] = useState<DiffLayout>("unified");
  const [goTo, setGoTo] = useState<{ path: string } | undefined>(undefined);
  const [target, setTarget] = useState<string | undefined>(undefined);
  const [base, setBase] = useState<string | undefined>(undefined);
  // What the session's row says of its work: another count, branch or turn's end reads the changes again.
  const [moved, setMoved] = useState("");
  const [diff, setDiff] = useState<{ base: string; bases?: string[]; target: string; targets: string[]; files: DiffFile[]; notice?: string; asked?: number } | undefined>(undefined);
  const [refused, setRefused] = useState<string | undefined>(undefined);
  const [unkept, setUnkept] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!props.session) return;
    const stop = api.sessions?.watch?.((v) => {
      if (v.id === props.session) setMoved(JSON.stringify([v.branch, v.changes, v.added, v.removed, v.status === "prompting"]));
    });
    return () => stop?.();
  }, [api, props.session]);

  // What is asked for from the transcript is in the comparison the panel opens with, whatever was picked since.
  const ask = props.openChanges;
  useEffect(() => {
    if (ask === undefined) return;
    setGoTo(undefined);
    setBase(undefined);
    setTarget(undefined);
  }, [ask?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  // One turn's own changes, for the ask they were read for: `false` when nothing of them is kept, or this engine can't say.
  const [turn, setTurn] = useState<{ n: number; files: DiffFile[]; notice?: string } | { n: number; files: false } | undefined>(undefined);
  const [whole, setWhole] = useState(false);
  useEffect(() => {
    setWhole(false);
    const made = ask?.made ?? [];
    if (ask === undefined || !core || !props.session || made.length === 0) return;
    let live = true;
    const calls = [...new Set(made.map((m) => m.call))];
    const reads: Promise<{ edits: KeptEdit[]; dropped: boolean }>[] = [];
    for (let i = 0; i < calls.length; i += CALLS_MAX) reads.push(core.call("session.turnChanges", { id: props.session, calls: calls.slice(i, i + CALLS_MAX) }) as never);
    Promise.all(reads).then(
      (all) => {
        if (!live) return;
        const edits = all.flatMap((r) => r.edits);
        if (edits.length === 0) return setTurn({ n: ask.n, files: false });
        const read = turnFiles(made, edits);
        setTurn({ n: ask.n, files: read.files, ...(read.missing && all.some((r) => r.dropped) ? { notice: S.dropped } : {}) });
      },
      () => live && setTurn({ n: ask.n, files: false }),
    );
    return () => { live = false; };
  }, [core, props.session, ask?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!core || !props.session) return;
    let live = true;
    const id = props.session;
    // One that took too long is asked for once more (its environment may only have been busy); then it is said in words of ours, not the connection's.
    const read = (again: boolean): void => {
      core.call("session.diff", { id, ...(base ? { base } : {}), ...(target ? { target } : {}) }).then(
        (d) => {
          if (!live) return;
          setRefused(undefined);
          setUnkept(undefined);
          setDiff({ ...d, files: d.files as DiffFile[], ...(ask !== undefined ? { asked: ask.n } : {}) });
        },
        (err: unknown) => {
          if (!live) return;
          const why = err instanceof Error ? err.message : String(err), late = / took longer than \d+ ms/.test(why);
          if (late && again) read(false); else setRefused(late ? S.tooLong : saidWords(why));
        },
      );
    };
    read(true);
    return () => {
      live = false;
    };
  }, [core, props.session, base, target, moved, ask?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  const asksTurn = ask !== undefined && (ask.made?.length ?? 0) > 0;
  const its = asksTurn && turn?.n === ask.n ? turn : undefined;
  // Its own changes are on their way: nothing else is drawn in their place for a moment.
  if (asksTurn && its === undefined) return <Reading />;
  const which = its !== undefined && its.files !== false ? <DiffShows whole={whole} onChange={(w) => { setGoTo(undefined); setWhole(w); }} /> : null;
  if (its !== undefined && its.files !== false && !whole) {
    const at = ask!;
    return (
      <>
        <Header slot={props.header}>
          {which}
          <span className="cl-diff-title__push" />
          <DiffFiles files={its.files} onPick={(path) => setGoTo({ path })} />
          <DiffLayoutSwitch layout={layout} onChange={setLayout} />
        </Header>
        <DiffPanel
          key={`turn:${at.n}`}
          files={its.files}
          layout={layout}
          {...(goTo !== undefined ? { goTo } : {})}
          initialOpen={at.file !== undefined ? [at.file] : its.files.slice(0, OPENED_MAX).map((f) => f.path)}
          {...(at.file !== undefined ? { inSight: at.file } : {})}
          {...(props.onOpenFile ? { onOpenFile: props.onOpenFile } : {})}
          {...(its.notice ? { notice: its.notice } : {})}
        />
      </>
    );
  }
  if (refused !== undefined && !diff) {
    return (
      <div className="cl-diff">
        <div className="cl-diff__empty" role="status">{S.refused(refused)}</div>
      </div>
    );
  }
  if (!diff) return <Reading />;
  const session = props.session;
  const asked = { ...(base ? { base } : {}), ...(target ? { target } : {}) };
  const seen = (file: DiffFile, on: boolean) => {
    const draw = (v: boolean) => setDiff((d) => d && { ...d, files: d.files.map((f) => (f.path === file.path && f.mark === file.mark ? { ...f, seen: v } : f)) });
    draw(on);
    setUnkept(undefined);
    core?.call("session.markSeen", { id: session, path: file.path, mark: file.mark, seen: on }).catch((err: unknown) => { draw(!on); setUnkept(errorWords(err)); });
  };
  // Drawn anew for each ask, once its read is here: the files asked for open, the others folded.
  const at = ask !== undefined && diff.asked === ask.n ? ask : undefined;
  const has = (path: string) => diff.files.some((f) => f.path === path);
  // In the list's own order: the topmost of them comes into sight.
  const there = at === undefined ? [] : diff.files.map((f) => f.path).filter((p) => at.files.includes(p));
  const wanted = at === undefined ? [] : at.file !== undefined ? [at.file] : at.files;
  // Only against a comparison there is: with none (no repository, an environment out of reach) the core's own notice says why.
  const without = diff.base === "" ? [] : wanted.filter((p) => !has(p));
  const first = at?.file !== undefined ? (has(at.file) ? at.file : undefined) : there[0];
  const opened = at === undefined ? (diff.files[0] ? [diff.files[0].path] : []) : at.file !== undefined ? there.filter((p) => p === at.file) : there.slice(0, OPENED_MAX);
  return (
    <>
      <Header slot={props.header}>
        {which}
        {diff.base !== "" ? <DiffTitle base={diff.base} bases={diff.bases ?? []} onBase={setBase} target={diff.target} targets={diff.targets} onTarget={setTarget} what={S.whatLong} /> : <span className="cl-diff-title" />}
        <DiffFiles files={diff.files} onPick={(path) => setGoTo({ path })} />
        <DiffLayoutSwitch layout={layout} onChange={setLayout} />
      </Header>
      <DiffPanel
        key={at?.n ?? 0}
        files={diff.files}
        layout={layout}
        initialOpen={opened}
        {...(goTo !== undefined ? { goTo } : {})}
        {...(first !== undefined ? { inSight: first } : {})}
        {...(without.length > 0 ? { without: S.without(without) } : {})}
        {...(core && session ? { onSeen: seen, readLines: (path: string, from: number, to: number) => core.call("session.diffLines", { id: session, path, from, to, ...asked }) } : {})}
        {...(props.onOpenFile ? { onOpenFile: props.onOpenFile } : {})}
        {...(refused !== undefined ? { notice: S.refused(refused) } : unkept !== undefined ? { notice: unkept } : diff.notice ? { notice: S.notice(diff.notice) } : {})}
      />
    </>
  );
}
