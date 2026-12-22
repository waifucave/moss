// The changes on the runtime: the `panel` entry keyed `diff`, for coding sessions only (`when.session: "coding"`). It
// reads the session's diff from the core (`session.diff`: its branch against the one it left, or what the person picks in
// the header row; read only and bounded, from the computer that runs the session), and again as the session's changes move.
// A refusal shows as a line saying why, and an empty list as "No changes" with the core's notice (not a repository, another
// computer that can't be reached).
import { useCore, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { DiffLayoutSwitch, DiffPanel, DiffTitle } from "./DiffPanel";
import { S } from "./strings";
import type { DiffFile, DiffLayout } from "./types";

export interface DiffEntryProps {
  session?: string;
  header?: HTMLElement | null;
  onOpenFile?: (path: string) => void;
}

function Header({ slot, children }: { slot: HTMLElement | null | undefined; children: ReactNode }) {
  return slot ? createPortal(<div className="cl-panel__head-own">{children}</div>, slot) : null;
}

export function DiffEntry({ props }: { props: DiffEntryProps }) {
  const core = useCore();
  const api = usePluginApi();
  const [layout, setLayout] = useState<DiffLayout>("unified");
  const [target, setTarget] = useState<string | undefined>(undefined);
  const [base, setBase] = useState<string | undefined>(undefined);
  // What the session's row says of its work: another count, branch or turn's end reads the changes again.
  const [moved, setMoved] = useState("");
  const [diff, setDiff] = useState<{ base: string; bases?: string[]; target: string; targets: string[]; files: DiffFile[]; notice?: string } | undefined>(undefined);
  const [refused, setRefused] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!props.session) return;
    const stop = api.sessions?.watch?.((v) => {
      if (v.id === props.session) setMoved(JSON.stringify([v.branch, v.changes, v.added, v.removed, v.status === "prompting"]));
    });
    return () => stop?.();
  }, [api, props.session]);

  useEffect(() => {
    if (!core || !props.session) return;
    let live = true;
    core.call("session.diff", { id: props.session, ...(base ? { base } : {}), ...(target ? { target } : {}) }).then(
      (d) => {
        if (!live) return;
        setRefused(undefined);
        setDiff({ ...d, files: d.files as DiffFile[] });
      },
      (err: unknown) => live && setRefused(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      live = false;
    };
  }, [core, props.session, base, target, moved]);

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
  return (
    <>
      <Header slot={props.header}>
        {diff.base !== "" && <DiffTitle base={diff.base} bases={diff.bases ?? []} onBase={setBase} target={diff.target} targets={diff.targets} onTarget={setTarget} />}
        <DiffLayoutSwitch layout={layout} onChange={setLayout} />
      </Header>
      <DiffPanel
        files={diff.files}
        layout={layout}
        {...(diff.files[0] ? { initialOpen: [diff.files[0].path] } : {})}
        {...(core && session ? { onSeen: seen, readLines: (path: string, from: number, to: number) => core.call("session.diffLines", { id: session, path, from, to, ...asked }) } : {})}
        {...(props.onOpenFile ? { onOpenFile: props.onOpenFile } : {})}
        {...(diff.notice ? { notice: diff.notice } : {})}
      />
    </>
  );
}
