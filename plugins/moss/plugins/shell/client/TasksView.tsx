// The background tasks' tab: the list (the panel plugin's), and, over it, the transcript of the one the person opened, with the way back,
// a stop while it runs, and its own composer to write to it. The list stays drawn behind it, so it comes back as it was left.
import { useEffect, useRef, type ReactNode } from "react";
import { IconBack } from "./icons";
import type { ShellRoute } from "./Shell";
import { S } from "./strings";
import { AgentTab } from "./Tabs";

export function TasksView({ open, onStop, onBack, navigate, children }: { open?: { session: string; title: string }; /** Stops it, while it runs. */ onStop?: () => void; onBack: () => void; navigate: (to: ShellRoute) => void; children: ReactNode }) {
  const back = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const was = useRef<string | undefined>(undefined);
  // The keyboard goes with the page: to the way back as it opens, to the list as it closes.
  useEffect(() => {
    if (open !== undefined && was.current === undefined) back.current?.focus();
    if (open === undefined && was.current !== undefined) list.current?.querySelector<HTMLElement>('[aria-expanded="true"]')?.focus();
    was.current = open?.session;
  }, [open?.session]);
  return (
    <>
      <div className="cl-tasks-list" ref={list} hidden={open !== undefined}>{children}</div>
      {open !== undefined && (
        <div className="cl-tasks-one">
          <div className="cl-tasks-one__head">
            <button ref={back} type="button" className="cl-tasks-one__back" aria-label={S.backToTasks} title={S.backToTasks} onClick={onBack}><IconBack /></button>
            <span className="cl-tasks-one__title" title={open.title}>{open.title}</span>
            {onStop !== undefined && <button type="button" className="cl-tasks-one__back" aria-label={S.stopTask(open.title)} title={S.stopTask(open.title)} onClick={onStop}><span className="cl-tasks-one__square" aria-hidden="true" /></button>}
          </div>
          <AgentTab key={open.session} props={{ app: "agent", task: true, session: open.session, navigate }} />
        </div>
      )}
    </>
  );
}
