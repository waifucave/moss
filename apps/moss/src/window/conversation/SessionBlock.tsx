import { sessionStateText } from "../../shared/window-words";
import { windowText } from "../window-text";
// A coding session a bot points to: a block of its own with the bubble's grey and corners and a thin rim, the coding agent's mark,
// the session's name, and under it where it runs and what it is doing, as far as the engine knows. Both are one line, so every block is as
// high as the next. The whole block opens it in
// MOSS Code; its id is never shown. A task the bot gave to a copy of itself stands the same way, and opens nothing.
import { useEffect, useState } from "react";
import { AgentMark, MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import type { SessionRef } from "../../shared/basic-reply";
import type { CodingSessionNow } from "../../shared/view";
import { bridge } from "../bridge";

/** What is known of the sessions on the page: read together, again while the window is looked at. */
type Known = { reached: boolean; now: ReadonlyMap<string, CodingSessionNow> };
const AGAIN_MS = 10_000;
const watching = new Map<(known: Known) => void, string>();
let timer: ReturnType<typeof setInterval> | undefined;
let soon: ReturnType<typeof setTimeout> | undefined;
let asked = 0;

async function read(): Promise<void> {
  const ask = bridge().codingSessions;
  if (ask === undefined || watching.size === 0) return;
  const mine = ++asked;
  const all = await ask([...new Set(watching.values())].slice(0, 64)).catch(() => undefined);
  if (mine !== asked) return;
  const known: Known = { reached: all !== undefined, now: new Map(all?.map((s) => [s.id, s])) };
  for (const tell of watching.keys()) tell(known);
}
const look = (): void => { if (document.visibilityState !== "hidden") void read(); };

function useSession(id: string | undefined): Known | undefined {
  const [known, setKnown] = useState<Known>();
  useEffect(() => {
    if (id === undefined) return;
    watching.set(setKnown, id);
    // The blocks of one answer are there together: one reading serves them.
    soon ??= setTimeout(() => { soon = undefined; void read(); });
    timer ??= setInterval(look, AGAIN_MS);
    window.addEventListener("focus", look);
    return () => {
      window.removeEventListener("focus", look);
      watching.delete(setKnown);
      if (watching.size === 0) { clearInterval(timer); timer = undefined; }
    };
  }, [id]);
  return known;
}

export function SessionBlock({ session, now: given }: { session: SessionRef; /** What a page that read the sessions itself knows of this one. */ now?: CodingSessionNow }) {
  const known = useSession(given === undefined ? session.id : undefined);
  const now = given ?? known?.now.get(session.id);
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  const missing = known !== undefined && now === undefined;
  const line = failed && !missing ? windowText("moss.bots.session.failedOpen")
    : missing ? known.reached ? windowText("moss.bots.session.gone") : windowText("moss.bots.session.away")
    : opening ? windowText("moss.bots.session.opening") : undefined;
  return <button type="button" className="basic-session" data-missing={missing || undefined} disabled={opening || now?.task} onClick={async (e) => {
    if (!e.nativeEvent.isTrusted) return;
    setOpening(true); setFailed(false);
    const ok = await bridge().openCodingSession?.(session.id).catch(() => false);
    setFailed(!ok); setOpening(false);
    if (!ok) void read();
  }}>
    {now?.agent !== undefined ? <AgentMark backend={now.agent} size={24} /> : <span className="basic-session__mark">{now?.task ? <MossIcon name="agent" size={20} /> : missing && <MossIcon name="terminal" size={20} />}</span>}
    <span className="basic-session__words"><span className="basic-session__name">{now?.title ?? session.title}</span><small role={failed ? "alert" : undefined}>
      {/* What it is doing is always read whole: a long environment's name gives way. */}
      <span className="basic-session__name">{line ?? now?.computer}</span>{line === undefined && now?.state ? <span>{now.computer ? " · " : ""}{sessionStateText(now.state)}</span> : null}</small></span>
    {!missing && !now?.task && <MossIcon name="open" size={16} />}
  </button>;
}
