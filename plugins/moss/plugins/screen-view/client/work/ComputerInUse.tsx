// MOSS Code: the screen a session's working line closes round while its agent uses a computer (the spot `conversation.end`, whose `data-closes-round` takes the line in),
// and the page it opens over the window, with a cross. Everything a person sees is the two apps' own (`ScreenInBubble`, `AgentScreen`).
import { MossIcon, useCore, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ScreenSources } from "../ScreenView";
import { startSession } from "../session";
import type { Environment } from "../types";
import { windowText } from "../window-text";
import { AgentScreen } from "./AgentScreen";
import { ScreenInBubble } from "./ComputerCard";
import { workPort } from "./port";
import { useWork, useWorkPicture, workWords, type WorkPort } from "./work";

export function ComputerInUse({ props }: { props?: { session?: string; agent?: string } }) {
  const api = usePluginApi(), core = useCore();
  const port = useMemo(() => (core === undefined ? undefined : workPort(core)), [core]);
  const sources = useMemo((): ScreenSources | undefined => {
    const streams = api?.streams;
    if (core === undefined || streams === undefined) return undefined;
    return {
      computers: async () => (await api.computers?.list?.() ?? []) as Environment[],
      start: (computer, display, h, main) => startSession({ core, streams, ...(api.plugin?.id !== undefined ? { plugin: api.plugin.id } : {}) }, computer, display, h, main),
    };
  }, [api, core]);
  return <SessionAtComputer port={port} {...(sources === undefined ? {} : { sources })} session={props?.session} name={props?.agent ?? windowText("moss.screen-view.work.agent")} />;
}

/** The same without the plugin API, which a test and the gallery give themselves. */
export function SessionAtComputer({ port, sources, session, name, open: first = false }: { port: WorkPort | undefined; sources?: ScreenSources; session: string | undefined; name: string; open?: boolean }) {
  const who = useMemo(() => (session === undefined ? undefined : { session }), [session]);
  const work = useWork(port, who), picture = useWorkPicture(port, work);
  const [open, setOpen] = useState(first);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => { setOpen(first); }, [session]); // eslint-disable-line react-hooks/exhaustive-deps
  const over = work === undefined;
  // The agent is done: the bubble is its line again, and the page goes.
  useEffect(() => { if (over && !first) setOpen(false); }, [over]); // eslint-disable-line react-hooks/exhaustive-deps
  if (work === undefined || port === undefined) return null;
  const close = (): void => { setOpen(false); card.current?.querySelector<HTMLElement>("button")?.focus(); };
  return (
    <div ref={card} className="cl-use-end" data-closes-round={picture === undefined ? "plain" : "rim"} {...(work.taken !== undefined ? { "data-says": "" } : {})}>
      {/* While somebody has control the line says who; else it is the conversation's own, and the dots alone where that has none (a step that runs has them). */}
      {work.taken !== undefined ? <span className="cl-use-end__line">{workWords(name, work)}</span>
        : picture !== undefined ? <span className="cl-use-end__line cl-use-end__dots" aria-hidden="true"><i /><i /><i /></span> : null}
      <ScreenInBubble name={name} work={work} picture={picture} onOpen={() => setOpen(true)} />
      {open ? createPortal(<ScreenPage name={name} onClose={close}><AgentScreen name={name} work={work} picture={picture} port={port} {...(sources === undefined ? {} : { sources })} /></ScreenPage>, document.querySelector<HTMLElement>(".cl-window") ?? document.body) : null}
    </div>
  );
}

/** Over the whole window: whose screen it is, a cross, and the screen. */
function ScreenPage({ name, onClose, children }: { name: string; onClose: () => void; children: React.ReactNode }) {
  const page = useRef<HTMLDivElement>(null), title = windowText("moss.screen-view.work.screenOf", { name });
  useEffect(() => { page.current?.querySelector<HTMLElement>("[data-screen-close]")?.focus(); }, []);
  return (
    <div
      ref={page} className="cl-use-page" role="dialog" aria-modal="true" aria-label={title} data-computer-page
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        // (While the person has the screen its keys are that computer's, Escape too.)
        const there = page.current?.querySelector("[data-held]") !== null && (e.target as Element).closest?.(".cl-screen__view") !== null;
        if (e.key === "Escape" && !there) { e.preventDefault(); e.stopPropagation(); onClose(); return; }
        if (e.key !== "Tab" || there) return;
        const all = [...page.current!.querySelectorAll<HTMLElement>("button:not(:disabled)")], at = all.indexOf(document.activeElement as HTMLElement);
        if (all.length === 0) return;
        e.preventDefault();
        all[(at + (e.shiftKey ? -1 : 1) + all.length) % all.length]!.focus();
      }}
    >
      <header className="cl-use-page__head">
        <h2>{title}</h2>
        <button type="button" className="cl-use-page__close" data-screen-close aria-label={windowText("moss.screen-view.work.close")} title={windowText("moss.screen-view.work.close")} onClick={onClose}><MossIcon name="close" size={20} /></button>
      </header>
      {children}
    </div>
  );
}
