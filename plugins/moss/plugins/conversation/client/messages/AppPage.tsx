// The page of a connector's tool (MCP Apps), in the conversation under its row. One that says it can be shown larger has a small button for it, and may
// ask for it itself; it then lies over the conversation, with the connector's name and the way back. The message field stays usable, and so do the
// cards that wait: the page ends above them, for what it does may ask.
import { AppView } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconCross, IconLarger } from "../icons";
import { S } from "../strings";
import { bridgeLabel, connectorName, splitPluginTool } from "../tool-phrases";

/** How much of the conversation's lower end its waiting cards take, while a page lies over it. */
function useWaiting(over: HTMLElement | null): number {
  const [above, setAbove] = useState(0);
  useLayoutEffect(() => {
    const view = over?.querySelector<HTMLElement>(".cl-conv__viewport");
    if (over === null || view == null || typeof ResizeObserver === "undefined") return setAbove(0);
    const look = () => {
      const stack = view.querySelector<HTMLElement>(":scope > .cl-conv__stack");
      if (stack !== null) sizes.observe(stack);
      setAbove(stack === null ? 0 : Math.max(0, Math.round(over.getBoundingClientRect().bottom - stack.getBoundingClientRect().top)));
    };
    const sizes = new ResizeObserver(look), come = new MutationObserver(look);
    sizes.observe(view);
    come.observe(view, { childList: true });
    look();
    return () => { sizes.disconnect(); come.disconnect(); };
  }, [over]);
  return above;
}

export function AppPage({ session, callId, tool }: { session: string; callId: string; tool: string }) {
  const here = useRef<HTMLDivElement>(null);
  const [can, setCan] = useState(false);
  const [over, setOver] = useState<HTMLElement | null>(null);
  const [place, setPlace] = useState<HTMLElement | null>(null);
  const show = useCallback((larger: boolean) => setOver(larger ? here.current?.closest<HTMLElement>(".cl-conv") ?? null : null), []);
  useEffect(() => { if (!can) setOver(null); }, [can]);
  const back = useRef<HTMLButtonElement>(null);
  const was = useRef(false);
  const open = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (over !== null) back.current?.focus({ preventScroll: true });
    else if (was.current) open.current?.focus({ preventScroll: true });
    was.current = over !== null;
  }, [over]);
  const above = useWaiting(over);
  const name = connectorName(splitPluginTool(tool)?.namespace ?? bridgeLabel(tool) ?? tool);
  return (
    <div className="cl-conv-app" ref={here}>
      {can && (
        <div className="cl-conv-app__bar">
          <button type="button" ref={open} className="cl-conv-app__button" aria-label={S.pageLarger(name)} title={S.larger} onClick={() => show(true)}><IconLarger /></button>
        </div>
      )}
      <AppView call={{ session, callId }} larger={{ place, onCan: setCan, onAsk: show }} />
      {over !== null && createPortal(
        <section className="cl-conv-page" aria-label={name} style={{ bottom: above }} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); show(false); } }}>
          <header className="cl-conv-page__bar">
            <span className="cl-conv-page__name">{name}</span>
            <button type="button" ref={back} className="cl-conv-app__button" aria-label={S.pageBack} title={S.pageBack} onClick={() => show(false)}><IconCross /></button>
          </header>
          <div className="cl-conv-page__place" ref={setPlace} />
        </section>,
        over,
      )}
    </div>
  );
}
