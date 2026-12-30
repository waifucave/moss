// The page that moves a session to another of the person's environments, over the window. The engine does the moving and says how it stands
// (`session.moveStatus`, asked about once a second while the page is open); every step is the person's own press. Closing the page stops
// nothing: a move that began goes on, and the page opens where it stands. While a request waits in the window the page steps aside, so it
// never lies over one. A session of either kind uses it: one with a folder (coding) and one without (a chat), for which the answers simply
// leave the folder's part out. `useMoveSession` is the page for whatever opens it (a menu, a button), `MoveButton` the button.
import { errorWords, saidWords } from "../said-words";
import { Answer, Answers } from "../answers";
import { MossIcon } from "../icons";
import { useDims } from "../dims";
import { useOverWaits } from "../over-waits";
import { WindowOver } from "../window-over";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { S } from "./strings";

/** One thing that may go along (`MoveThing`), with the door's own id for it. */
export interface MoveItem {
  id: string;
  name: string;
  kind: "file" | "folder";
  size: number;
  by: "agent" | "attached" | "wrote" | "read" | "guess" | "ignored" | "scratch";
  why?: string;
  where?: string;
  ticked: boolean;
}

/** Of a project: how many sessions go with the main one, those that stay and why, and its further folders, which stay. */
export interface MoveProject {
  sessions: number;
  stays: { session: string; title?: string; environment: string; why: "elsewhere" | "program" | "folder"; agent?: string }[];
  folders: string[];
  /** Folders a copy of which is there already, with sessions of the project in it, where what goes now comes with a copy of its own. */
  apart?: string[];
}

/** How a move stands (the protocol's `MoveState`). */
export type MoveStand =
  | { state: "packing"; computer: string; asking: boolean }
  | { state: "ready"; computer: string; agent: "answered" | "silent" | "unasked"; note?: string; place?: string; worktree?: boolean; size: number; free: number; left?: string[]; things: MoveItem[]; project?: MoveProject }
  | { state: "moving"; computer: string; step: "reading" | "copying" | "placing"; percent?: number }
  | { state: "waiting"; computer: string; copy?: string }
  | { state: "done"; computer: string; root?: string }
  | { state: "failed"; computer: string; why: string }
  | { state: "stopped"; computer: string };

/** `1.2 GB`, `340 MB`, `12 KB`. */
export function sizeWords(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes, u = 0;
  while (n >= 1000 && u < units.length - 1) { n /= 1000; u++; }
  return `${u > 1 && n < 10 ? n.toFixed(1).replace(/\.0$/, "") : Math.round(n)} ${units[u]}`;
}

/** `home/Studio/projects/shop` as the person says it: `projects/shop`. */
const placeWords = (path: string): string => path.split("/").slice(2).join("/") || path;

/** A move that still goes on: the page opens on it, whichever environment was picked. */
export const underWay = (m: MoveStand | null | undefined): boolean => m != null && m.state !== "failed" && m.state !== "stopped" && m.state !== "done";

export interface MovePageProps {
  title: string;
  /** The environment picked. */
  to: string;
  /** Undefined until the engine answered; null: no move was begun. */
  stand: MoveStand | null | undefined;
  /** Why the last press did nothing, in the engine's words. */
  refused?: string;
  busy?: boolean;
  /** It is a chat: its folder is MOSS's own and goes whole. `stays`: the folders the person added to it, which don't go along. */
  chat?: { stays: readonly string[] };
  /** It is a project, moved by its main session: whoever works in it goes along, and nobody is asked. */
  project?: boolean;
  onPrepare(ask: boolean): void;
  onGo(take: string[]): void;
  onStop(): void;
  onCopy(): void;
  /** Goes to a session (the copy made here, or the moved one). */
  onOpen(session?: string): void;
  onClose(): void;
}

/** Words that end in a fade where they don't fit, never in dots. */
function Fade({ children }: { children: ReactNode }) {
  const at = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const e = at.current;
    if (e === null) return;
    const measure = () => { if (e.scrollWidth > e.clientWidth + 0.5) e.dataset.cut = ""; else delete e.dataset.cut; };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const watch = new ResizeObserver(measure);
    watch.observe(e);
    return () => watch.disconnect();
  }, [children]);
  return <span className="cl-move__fade" ref={at}>{children}</span>;
}

/** What is said beside a thing: the agent's own word for it, that it is only a guess, or where it lies. */
const why = (t: MoveItem): string | undefined => t.why ?? (t.by === "guess" ? S.moveGuess : t.by === "scratch" ? S.moveScratch : t.where);

function Things({ things, taken, onToggle }: { things: readonly MoveItem[]; taken: ReadonlySet<string>; onToggle(id: string): void }) {
  // What it only read, or a path only named in passing, is folded: it is rarely needed there.
  const [all, setAll] = useState(false);
  const main = things.filter((t) => t.ticked || (t.by !== "read" && t.by !== "guess" && t.by !== "ignored"));
  const rest = things.filter((t) => !main.includes(t));
  const row = (t: MoveItem) => (
    <li key={t.id}>
      <label className="cl-move__thing" title={[t.name, t.where].filter(Boolean).join(" · ")}>
        <input type="checkbox" checked={taken.has(t.id)} onChange={() => onToggle(t.id)} />
        <MossIcon name={t.kind} size={16} />
        <span className="cl-move__name"><Fade>{t.name}</Fade></span>
        {why(t) !== undefined && <span className="cl-move__why"><Fade>{saidWords(why(t)!)}</Fade></span>}
        <span className="cl-move__size">{sizeWords(t.size)}</span>
      </label>
    </li>
  );
  return (
    <>
      {main.length > 0 && <ul className="cl-move__things" aria-label={S.moveThings}>{main.map(row)}</ul>}
      {rest.length > 0 && (
        <>
          <button type="button" className="cl-move__more" aria-expanded={all} onClick={() => setAll(!all)}>{S.moveRest(rest.length)}<MossIcon name={all ? "chevron-down" : "chevron-right"} size={12} /></button>
          {all && <ul className="cl-move__things" aria-label={S.moveRest(rest.length)}>{rest.map(row)}</ul>}
        </>
      )}
    </>
  );
}

/** What of a project doesn't go along, said before the press. */
function Stays({ of, to }: { of: MoveProject; to: string }) {
  const words = (s: MoveProject["stays"][number]): string => (s.why === "elsewhere" ? S.moveRunsAt(s.environment) : s.why === "folder" ? S.moveNoFolder : S.moveProgram(s.agent));
  return (
    <>
      {of.apart !== undefined && of.apart.length > 0 && <p>{S.moveApart(to, of.apart)}</p>}
      {of.stays.length > 0 && (
        <>
          <h3 className="cl-move__label">{S.moveMembersStay}</h3>
          <ul className="cl-move__things" aria-label={S.moveMembersStay}>
            {of.stays.map((s) => (
              <li key={s.session} className="cl-move__thing cl-move__thing--stays" title={[s.title, words(s)].filter(Boolean).join(" · ")}>
                <MossIcon name="chat" size={16} />
                <span className="cl-move__name"><Fade>{s.title ?? S.moveUntitled}</Fade></span>
                <span className="cl-move__why"><Fade>{words(s)}</Fade></span>
              </li>
            ))}
          </ul>
        </>
      )}
      {of.folders.length > 0 && <p className="cl-move__quiet">{S.moveFurther(of.folders.map((p) => p.split("/").filter(Boolean).at(-1) ?? p))}</p>}
    </>
  );
}

export function MovePage({ title, to, stand, refused, busy = false, chat, project = false, onPrepare, onGo, onStop, onCopy, onOpen, onClose }: MovePageProps) {
  const box = useRef<HTMLDivElement>(null);
  const things = stand?.state === "ready" ? stand.things : [];
  const key = things.map((t) => t.id).join("|");
  const [taken, setTaken] = useState<ReadonlySet<string>>(new Set());
  // The engine's own ticks, whenever its list is another one.
  useEffect(() => { setTaken(new Set(things.filter((t) => t.ticked).map((t) => t.id))); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const [noted, setNoted] = useState(false);
  useEffect(() => { box.current?.focus(); }, []);
  const ground = useRef<HTMLDivElement>(null);
  const over = useOverWaits(ground);
  useDims(!over.aside);
  const where = stand?.computer ?? to;
  const button = (label: string, on: () => void, main = false) => <Answer main={main} keyed={main} disabled={busy} onPress={on}>{label}</Answer>;

  let body: ReactNode, foot: ReactNode;
  switch (stand?.state) {
    case undefined:
      body = stand === undefined ? <p>{project ? S.moveLookingProject : chat === undefined ? S.moveLooking : S.moveLookingChat}</p> : chat !== undefined || project ? null : <p>{S.moveStart(where)}</p>;
      foot = stand === undefined ? null : chat !== undefined || project ? button(S.moveAgain, () => onPrepare(false), true) : <>{button(S.moveSkipAsking, () => onPrepare(false))}{button(S.moveContinue, () => onPrepare(true), true)}</>;
      break;
    case "packing":
      body = <><p role="status">{S.movePacking(where)}</p>{stand.asking && <p className="cl-move__quiet">{S.moveAsking}</p>}</>;
      foot = button(S.moveStop, onStop);
      break;
    case "ready":
      body = (
        <>
          <p>{stand.project !== undefined ? S.moveProject(where, stand.project.sessions, placeWords(stand.place ?? "")) : chat !== undefined ? S.moveWholeChat(where) : stand.place === undefined ? S.moveWhole(where) : S.movePlace(where, placeWords(stand.place))}{stand.worktree && ` ${S.moveWorktree}`}</p>
          <p className="cl-move__quiet">{S.moveSize(sizeWords(stand.size), sizeWords(stand.free))}</p>
          {chat !== undefined && chat.stays.length > 0 && <p>{S.moveFoldersStay(chat.stays.map((p) => p.split("/").filter(Boolean).at(-1) ?? p))}</p>}
          {stand.project !== undefined && <Stays of={stand.project} to={where} />}
          {stand.left?.map((l) => <p key={l}>{l}</p>)}
          {stand.agent === "silent" && <p className="cl-move__quiet">{S.moveSilent}</p>}
          {stand.note !== undefined && stand.note !== "" && (
            <>
              <button type="button" className="cl-move__more" aria-expanded={noted} onClick={() => setNoted(!noted)}>{S.moveNote}<MossIcon name={noted ? "chevron-down" : "chevron-right"} size={12} /></button>
              {noted && <p className="cl-move__note">{stand.note}</p>}
            </>
          )}
          {things.length > 0 && <h3 className="cl-move__label">{stand.place === undefined ? S.moveThingsAlone : S.moveThings}</h3>}
          <Things things={things} taken={taken} onToggle={(id) => setTaken((was) => { const next = new Set(was); if (!next.delete(id)) next.add(id); return next; })} />
          {stand.place !== undefined && chat === undefined && <p className="cl-move__quiet">{stand.project !== undefined ? S.moveStaysAll : S.moveStays}</p>}
        </>
      );
      foot = <>{button(S.moveCancel, onStop)}{button(S.moveGo(where), () => onGo(things.filter((t) => taken.has(t.id)).map((t) => t.id)), true)}</>;
      break;
    case "moving":
      body = (
        <>
          <p role="status">{S.moveStep[stand.step](where)}</p>
          <span className="cl-move__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} {...(stand.percent === undefined ? {} : { "aria-valuenow": stand.percent })}><span style={{ width: `${stand.percent ?? (stand.step === "placing" ? 100 : 0)}%` }} /></span>
          <p className="cl-move__quiet">{S.moveNothingLeft}</p>
        </>
      );
      foot = button(S.moveStop, onStop);
      break;
    case "waiting":
      body = <><p role="status">{S.moveWaiting(where)}</p>{stand.copy === undefined && <p className="cl-move__quiet">{S.moveCopyMeans(where)}</p>}</>;
      foot = stand.copy === undefined ? button(S.moveCopy, onCopy, true) : button(S.moveOpenCopy, () => onOpen(stand.copy), true);
      break;
    case "done":
      body = <><p role="status">{S.moveDone(where)}</p>{stand.root !== undefined && chat === undefined && <p className="cl-move__quiet">{placeWords(stand.root)}</p>}</>;
      foot = button(project ? S.moveOpenProject : chat === undefined ? S.moveOpen : S.moveOpenChat, () => onOpen(), true);
      break;
    case "failed":
      body = <p role="alert">{saidWords(stand.why)}</p>;
      foot = button(S.moveAgain, () => onPrepare(!project), true);
      break;
    case "stopped":
      body = <p role="status">{S.moveStopped}</p>;
      foot = button(S.moveAgain, () => onPrepare(!project), true);
      break;
  }
  return (
    <div ref={ground} className="cl-move" hidden={over.aside} onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <WindowOver ref={box} className="cl-move__window" title={S.moveTitle(title, where)} closeLabel={S.moveClose} onClose={onClose} {...(foot !== null ? { foot: <Answers>{foot}</Answers> } : {})}>
        <div className="cl-move__body">{body}{refused !== undefined && <p className="cl-move__refused" role="alert">{refused}</p>}</div>
      </WindowOver>
      {over.line}
    </div>
  );
}

type Call = (method: string, params: unknown) => Promise<unknown>;

/** The page over the window, with the engine behind it. `aside`: a request waits, so nothing is drawn; what the page knows is kept. */
export function MoveSession({ session, title, to, chat = false, project = false, asked, aside, call, onOpen, onClose }: { session: string; title: string; to: string; chat?: boolean; project?: boolean; /** The press has asked already: undefined when it is being looked at, else why not. */ asked?: Promise<string | undefined>; aside: boolean; call: Call; onOpen(session: string): void; onClose(): void }) {
  const [stand, setStand] = useState<MoveStand | null | undefined>(undefined);
  const [refused, setRefused] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  const read = useCallback(async () => {
    const now = await call("session.moveStatus", { id: session }).catch(() => undefined) as MoveStand | null | undefined;
    if (live.current && now !== undefined) setStand(now);
  }, [call, session]);
  useEffect(() => {
    live.current = true;
    if (asked !== undefined) {
      // (One that goes on already refuses a second: then that one is what is shown.)
      void asked.then(async (why) => {
        const now = await call("session.moveStatus", { id: session }).catch(() => null) as MoveStand | null;
        if (!live.current) return;
        setStand(why === undefined || underWay(now) ? now : null);
        if (why !== undefined && !underWay(now)) setRefused(why);
      });
      return () => { live.current = false; };
    }
    // What an earlier move ended with is not this one's: the page starts anew unless one still goes on.
    void call("session.moveStatus", { id: session }).then((now) => { if (live.current) setStand(underWay(now as MoveStand | null) ? now as MoveStand : null); }, () => { if (live.current) setStand(null); });
    return () => { live.current = false; };
  }, [call, session]);
  const [stays, setStays] = useState<readonly string[]>([]);
  useEffect(() => {
    if (!chat) return;
    call("session.offers", { id: session }).then((o) => { const f = (o as { folders?: unknown } | undefined)?.folders; if (live.current && Array.isArray(f)) setStays(f.filter((x): x is string => typeof x === "string")); }, () => undefined);
  }, [chat, call, session]);
  const goes = underWay(stand);
  useEffect(() => {
    if (!goes) return;
    const timer = setInterval(() => void read(), 1_000);
    return () => clearInterval(timer);
  }, [goes, read]);
  const act = (method: string, params: object = {}): void => {
    setRefused(undefined);
    setBusy(true);
    call(method, { id: session, ...params }).then(async (r) => {
      const copy = method === "session.moveCopy" ? (r as { id?: unknown } | undefined)?.id : undefined;
      if (typeof copy === "string") onOpen(copy); else await read();
    }, (err: unknown) => { if (live.current) setRefused(err instanceof Error && err.message !== "" ? errorWords(err) : S.moveRefused); }).finally(() => { if (live.current) setBusy(false); });
  };
  if (aside) return null;
  return (
    <MovePage title={title} to={to} stand={stand} busy={busy} {...(refused !== undefined ? { refused } : {})} {...(chat ? { chat: { stays } } : {})} {...(project ? { project } : {})} onClose={onClose}
      onPrepare={(ask) => act("session.move", { computer: stand?.computer ?? to, ...(ask ? {} : { ask: false }) })}
      onGo={(take) => act("session.moveGo", { take })} onStop={() => act("session.moveStop")} onCopy={() => act("session.moveCopy")} onOpen={(id) => onOpen(id ?? session)} />
  );
}

/** What a menu or a button needs to open the page: `open` with the session and where to, and `page` to draw
 *  in the window (`.cl-window`), over everything else. */
export function useMoveSession({ call, aside, onOpen }: { call: Call | undefined; aside: boolean; onOpen(session: string): void }): { open(id: string, title: string, to: string, /** A chat, or a project by its main session: neither asks an agent first. */ whole?: boolean | "project"): void; page: ReactNode } {
  const [moving, setMoving] = useState<{ id: string; title: string; to: string; whole: boolean | "project"; asked?: Promise<string | undefined> } | undefined>(undefined);
  const open = useCallback((id: string, title: string, to: string, whole: boolean | "project" = false) => {
    // Its agent isn't asked anything: the press itself has it looked at, how large it is. Nothing is copied before the person's yes.
    const asked = whole === false || call === undefined ? undefined : call("session.move", { id, computer: to, ask: false }).then(() => undefined, (err: unknown) => (err instanceof Error && err.message !== "" ? errorWords(err) : S.moveRefused));
    setMoving({ id, title, to, whole, ...(asked === undefined ? {} : { asked }) });
  }, [call]);
  return {
    open,
    page: moving === undefined || call === undefined ? null : (
      <MoveSession key={`${moving.id} ${moving.to}`} session={moving.id} title={moving.title} to={moving.to} chat={moving.whole === true} project={moving.whole === "project"} {...(moving.asked === undefined ? {} : { asked: moving.asked })} aside={aside} call={call}
        onOpen={(id) => { setMoving(undefined); onOpen(id); }} onClose={() => setMoving(undefined)} />
    ),
  };
}

/** The button that opens the page for one environment: "Move here" where that is the one the person sits at. */
export function MoveButton({ to, here, disabled = false, onPress }: { to: string; here: boolean; disabled?: boolean; onPress(to: string): void }) {
  return <button type="button" className="cl-move__button" title={S.moveGo(to)} disabled={disabled} onClick={() => onPress(to)}>{here ? S.moveHere : S.moveGo(to)}</button>;
}

/** The line over a chat's box where another environment runs it: which one, and the button that brings it here. That one off (`off`), the
 *  chat goes on here only in a copy of what was said, where that is here (`onCopy`), and what such a copy lacks stands there before the press. */
export function MoveHere({ from, to, off = false, busy = false, refused, onPress, onCopy }: { from: string; to: string; off?: boolean; busy?: boolean; refused?: string; onPress(to: string): void; onCopy?(): void }) {
  return (
    <div className="cl-move__here" role="status">
      <span>{refused === "" ? S.moveRefused : refused ?? (!off ? S.moveRunsOn(from) : onCopy === undefined ? S.moveIsOff(from) : S.moveWordsStay(from))}</span>
      {!off ? <MoveButton to={to} here onPress={onPress} /> : onCopy !== undefined && <button type="button" className="cl-move__button" disabled={busy} onClick={onCopy}>{S.moveCopy}</button>}
    </div>
  );
}
