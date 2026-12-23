// The changes on the runtime: the `panel` entry keyed `diff`, for coding sessions only (`when.session: "coding"`). It
// reads the session's diff from the core (`session.diff`: its branch against the one it left, or what the person picks in
// the header row; read only and bounded, from the computer that runs the session), and again as the session's changes move.
// A refusal shows as a line saying why, and an empty list as "No changes" with the core's notice (not a repository, another
// computer that can't be reached).
import { useCore, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { DiffFiles, DiffLayoutSwitch, DiffPanel, DiffTitle } from "./DiffPanel";
import { S } from "./strings";
import type { DiffFile, DiffLayout } from "./types";

export interface DiffEntryProps {
  session?: string;
  header?: HTMLElement | null;
  onOpenFile?: (path: string) => void;
  /** Files asked for from the transcript, by their paths in the session's folder: they stand open, `file` (or the topmost of them) in sight.
   *  `n` counts the asks, so the same ones can be asked for again. */
  openChanges?: { files: string[]; file?: string; n: number };
}

/** The most of the files asked for that open at once. */
const OPENED_MAX = 10;

function Header({ slot, children }: { slot: HTMLElement | null | undefined; children: ReactNode }) {
  return slot ? createPortal(<div className="cl-panel__head-own">{children}</div>, slot) : null;
}

export function DiffEntry({ props }: { props: DiffEntryProps }) {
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

  useEffect(() => {
    if (!core || !props.session) return;
    let live = true;
    core.call("session.diff", { id: props.session, ...(base ? { base } : {}), ...(target ? { target } : {}) }).then(
      (d) => {
        if (!live) return;
        setRefused(undefined);
        setDiff({ ...d, files: d.files as DiffFile[], ...(ask !== undefined ? { asked: ask.n } : {}) });
      },
      (err: unknown) => live && setRefused(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      live = false;
    };
  }, [core, props.session, base, target, moved, ask?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  if (refused !== undefined && !diff) {
    return (
      <div className="cl-diff">
        <div className="cl-diff__empty" role="status">{S.refused(refused)}</div>
      </div>
    );
  }
  if (!diff) return null;
  const session = props.session;
  const asked = { ...(base ? { base } : {}), ...(target ? { target } : {}) };
  const seen = (file: DiffFile, on: boolean) => {
    const draw = (v: boolean) => setDiff((d) => d && { ...d, files: d.files.map((f) => (f.path === file.path && f.mark === file.mark ? { ...f, seen: v } : f)) });
    draw(on);
    core?.call("session.markSeen", { id: session, path: file.path, mark: file.mark, seen: on }).catch(() => draw(!on));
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
        {...(diff.notice ? { notice: diff.notice } : {})}
      />
    </>
  );
}
