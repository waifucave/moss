// One block on the canvas (spec revision 20, §9.5): the agent's mark, the title, `agent · model · effort` and one status
// line; a whole, still frame while it needs the person (that wins), light going round it while it runs, slow marching dashes
// while it waits on background jobs (running wins), nothing while it is still. Its four connection points: left, who started it; right, what it started; top and bottom, other main
// sessions it talks to. A joined point always shows; the others while the cursor is near.
//
// Pressed (a click, Enter or Space), it grows a little and shows the session's last line, a composer that sends as the
// person, and "Open tab". A bot's block offers "Open in MOSS" instead. A subagent's has no composer (no one can message
// it) and opens its session's tab.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type SyntheticEvent } from "react";
import { fitOpenCard, OPEN_GROW, type OpenRoom, type Rect } from "./layout";
import type { BackendLook } from "./look";
import type { Reaction } from "./message";
import { MossIcon, SessionIdentity, BotFace } from "@waifucave/moss-plugin-sdk/ui";
import type { Block } from "./model";
import { S } from "./strings";

export type Port = "l" | "r" | "t" | "b";

/** The points each kind of block has: a bot starts sessions (right) and may talk to one (top, bottom); a subagent is
 *  started (left) and starts nothing a person can see. */
export const PORTS: Readonly<Record<Block["type"], readonly Port[]>> = { main: ["l", "r", "t", "b"], sub: ["l", "r"], bot: ["r", "t", "b"] };

/** Whether an event is the person's own: a page's own `click()` or a dispatched event is not, and sends nothing (the app
 *  refuses it too; this keeps the page from even asking). */
export const byPerson = (e: SyntheticEvent): boolean => e.nativeEvent.isTrusted === true;

/** A reaction of a block's effect to a message: what, when, from which side, and the sender's colour it turns from. */
export type BlockReaction = Reaction & { key: string; from?: string };

export interface BlockViewProps {
  block: Block;
  rect: Rect;
  look?: BackendLook;
  open: boolean;
  /** The free room around it while open (layout.ts `openRoom`): its card never covers another block's head. */
  room?: OpenRoom;
  joined: ReadonlySet<Port>;
  dragging?: boolean;
  /** A message arriving at a running block: its running light starts at that point (a turn of `start` degrees on the
   *  turning layer) when the light arrives (`delay` s), taking over from it. */
  handover?: { id: number; start: number; delay: number };
  /** How its own effect reacts to messages crossing now (message.ts), each keyed so it plays once. */
  reacts?: readonly BlockReaction[];
  /** How many of the person's messages it got while the canvas was open (a steady mark beside the point's light). */
  heard?: number;
  /** The session's last line while open: undefined while it is read, null when it has none. */
  line?: string | null;
  onToggle(id: string): void;
  onClose(): void;
  onHeadPointerDown?(e: PointerEvent<HTMLButtonElement>, id: string): void;
  onSend(session: string, text: string): Promise<void>;
  onOpenTab(session: string): void;
  onOpenInMoss(bot: string): Promise<void>;
}

/** `agent · model · effort` for the announcement, the agent's name once. */
function metaWithAgent(b: Block): string {
  if (b.agent === undefined || b.meta.startsWith(b.agent)) return b.type === "sub" ? [S.subagent, b.meta].filter(Boolean).join(" · ") : b.meta;
  return [b.agent, b.type === "sub" ? S.subagent : undefined, b.meta].filter(Boolean).join(" · ");
}

export function BlockView(p: BlockViewProps) {
  const { block: b, rect, open } = p;
  const [fit, setFit] = useState<{ shift: number; maxH: number } | undefined>(undefined);
  // An open card that rises over its own gap takes the whole block up with it, so nothing of it lies unseen over what is below.
  const up = open ? (fit?.shift ?? 0) : 0;
  // Open, it grows a little to the right; its points stay where its lines meet it (`--bw`, `--bh`: its closed size).
  const grow = open ? Math.min(OPEN_GROW[b.type], p.room?.grow ?? Infinity) : 0;
  // The agent's colour(s) at full hue: `--brand` (and `--brand2` for a two-colour mark); none for a black-and-white brand,
  // whose mark and motion then wear the theme's text colour (styles.css).
  const style = {
    left: rect.x, top: rect.y - up, width: rect.w + grow, "--bw": `${rect.w}px`, "--bh": `${rect.h}px`, minHeight: rect.h,
    ...(up > 0 ? { "--up": `${up}px` } : {}),
    ...(b.brand !== undefined ? { "--brand": b.brand } : {}), ...(b.brand2 !== undefined ? { "--brand2": b.brand2 } : {}),
  } as CSSProperties;
  // Announced whole: the title, the agent's name (its mark names it on screen), its model and effort, its state.
  const label = S.state(b.title, b.type === "bot" ? S.bot : metaWithAgent(b), b.status);
  const markLook = p.look ?? { id: b.backend ?? b.title, name: b.agent ?? b.title, ...(b.brand !== undefined ? { color: b.brand } : {}), ...(b.brand2 !== undefined ? { color2: b.brand2 } : {}) };
  const head = useRef<HTMLButtonElement>(null);
  // Open, the card takes the room that is free around it and no more: down first, then up over its own gap, else its height is capped
  // and its last line scrolls inside it (the composer stays). No block moves for it. `natural` is read with the cap off, before paint.
  const card = useRef<HTMLDivElement>(null);
  const roomDown = p.room?.down;
  const roomUp = p.room?.up;
  const roomGrow = p.room?.grow;
  useLayoutEffect(() => {
    const el = card.current;
    if (!open || el === null || p.room === undefined) { setFit(undefined); return; }
    const prev = el.style.maxHeight;
    el.style.maxHeight = "none";
    const natural = el.offsetHeight;
    el.style.maxHeight = prev;
    const next = fitOpenCard(natural, rect.h, p.room);
    setFit((cur) => (cur !== undefined && cur.shift === next.shift && cur.maxH === next.maxH ? cur : next));
  }, [open, roomDown, roomUp, roomGrow, rect.h, p.line]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => {
    p.onClose();
    head.current?.focus();
  };
  return (
    <li
      className="cv-node"
      data-type={b.type}
      data-motion={b.motion}
      data-needs={b.needsYou}
      data-open={open || undefined}
      data-dragging={p.dragging || undefined}
      data-block={b.id}
      {...(p.heard !== undefined && p.heard > 0 ? { "data-heard": p.heard } : {})}
      style={style}
      onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229 && open) { e.stopPropagation(); close(); } }}
    >
      {b.motion === "running" && !b.needsYou && (
        <span
          key={p.handover?.id ?? "ring"}
          className="cv-ring"
          data-handover={p.handover !== undefined || undefined}
          style={p.handover !== undefined ? ({ "--a0": `${p.handover.start}deg`, "--ring-delay": `${Math.round(p.handover.delay * 1000) / 1000}s` } as CSSProperties) : undefined}
          aria-hidden="true"
        />
      )}
      {p.reacts?.map((r) => (
        <span
          key={r.key}
          className="cv-react"
          data-kind={r.kind}
          data-morph={r.from !== undefined || undefined}
          style={{
            "--delay": `${Math.round(r.delay * 1000) / 1000}s`, "--dur": `${Math.round(r.dur * 1000) / 1000}s`,
            ...(r.from !== undefined ? { "--from": r.from } : {}),
          } as CSSProperties}
          aria-hidden="true"
        >
          <i className="cv-react__from" />
          {r.from !== undefined && <i className="cv-react__to" />}
        </span>
      ))}
      {b.motion === "waiting" && !b.needsYou && (
        <svg className="cv-march" aria-hidden="true">
          <rect className="cv-march__rect" />
        </svg>
      )}
      <div
        ref={card}
        className="cv-card"
        {...(open && fit !== undefined ? { "data-fit": fit.shift > 0 ? "up" : "down", style: { maxHeight: fit.maxH } } : {})}
      >
        <button
          ref={head}
          type="button"
          className="cv-head"
          aria-expanded={open}
          aria-label={label}
          onPointerDown={(e) => p.onHeadPointerDown?.(e, b.id)}
          onClick={() => p.onToggle(b.id)}
        >
          {b.type === "bot" ? (
            <span className="cv-bothead">
              <BotFace bot={b.bot ?? b.id} name={b.title} {...(b.face !== undefined ? { face: b.face as never } : {})} size={38} state={b.botState ?? "idle"} />
              <span className="cv-text">
                <span className="cv-title" title={b.title}>{b.title}</span>
                {/* The face shows its mood by motion alone, so it is said in words too. */}
                <span className="cv-meta">{S.bot} · {b.status}</span>
              </span>
            </span>
          ) : (
            <>
              <span className="cv-row">
                <SessionIdentity className="cv-markwrap" backend={markLook} variant={b.type === "sub" ? "sub" : "block"}
                  mood={b.shardMood ?? "idle"} attention={b.shardAttention}
                  title={<span className="cv-title" title={b.title}>
                    {b.title}
                    {b.type === "sub" && <span className="cv-tag">{S.sub}</span>}
                  </span>}
                  detail={<span className="cv-meta-row" title={b.meta || undefined}>
                    <span className="cv-meta">{b.meta || " "}</span>
                  </span>}
                />
              </span>
              <span className="cv-status">
                <span className="cv-dot" aria-hidden="true" />
                <span className="cv-status__text">{b.status}{b.environment && ` · ${b.environment}`}</span>
              </span>
            </>
          )}
        </button>
        {open && <More {...p} onClose={close} />}
      </div>
      {PORTS[b.type].map((port) => (
        <span key={port} className="cv-port" data-port={port} data-on={p.joined.has(port) || undefined} aria-hidden="true" />
      ))}
    </li>
  );
}

function More(p: BlockViewProps) {
  const b = p.block;
  const [error, setError] = useState<string | undefined>();
  if (b.type === "bot") {
    return (
      <div className="cv-more">
        <div className="cv-actions">
          <button
            type="button"
            className="cv-button"
            onClick={(e) => {
              if (!byPerson(e) || b.bot === undefined) return;
              setError(undefined);
              void p.onOpenInMoss(b.bot).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
            }}
          >
            {S.openInMoss} <MossIcon name="open" size={12} />
          </button>
        </div>
        {error !== undefined && <p className="cv-error" role="alert">{error}</p>}
      </div>
    );
  }
  return (
    <div className="cv-more">
      <p className="cv-last">{p.line === undefined ? S.readingLine : p.line === null ? S.noLine : p.line}</p>
      {b.messageable && b.session !== undefined && <Composer session={b.session} title={b.title} onSend={p.onSend} />}
      <div className="cv-actions">
        <button type="button" className="cv-button" onClick={() => b.session !== undefined && p.onOpenTab(b.session)}>
          {b.type === "sub" ? S.openParent : S.openTab} <MossIcon name="open" size={12} />
        </button>
      </div>
    </div>
  );
}

/** A reply typed in a block and not sent, by session: closing the block (a press elsewhere, Escape) doesn't lose it. */
const unsent = new Map<string, string>();

/** The block's composer: the person's own words to this session, sent from inside their own key press or click
 *  (`useUserSend`, through `onSend`), one send per press: a held Enter's repeats, a press while one is on its way and an
 *  event the page makes itself send nothing. */
export function Composer({ session, title, onSend }: { session: string; title: string; onSend(session: string, text: string): Promise<void> }) {
  const [text, setWords] = useState(() => unsent.get(session) ?? "");
  const setText = (words: string) => { if (words === "") unsent.delete(session); else unsent.set(session, words); setWords(words); };
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const busy = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus(), []);
  const fire = (e: SyntheticEvent) => {
    if (!byPerson(e)) return;
    const words = text.trim();
    if (words === "" || busy.current) return;
    busy.current = true;
    setSending(true);
    setError(undefined);
    // Called here, inside the press: the app counts it as the person's only then.
    void onSend(session, words).then(
      // What the person typed while it was on its way stays: only the words sent are cleared, in a block closed meanwhile too.
      () => { if (unsent.get(session)?.trim() === words) unsent.delete(session); setWords((now) => (now.trim() === words ? "" : now)); },
      (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
    ).finally(() => {
      busy.current = false;
      setSending(false);
    });
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    if (!e.repeat) fire(e);
  };
  return (
    <div className="cv-composer">
      <textarea
        ref={field}
        className="cv-composer__field"
        rows={1}
        value={text}
        placeholder={S.message}
        aria-label={S.messageLabel(title)}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
      />
      <button type="button" className="cv-send" disabled={sending || text.trim() === ""} onClick={fire}>
        {sending ? S.sending : S.send}
      </button>
      {error !== undefined && <p className="cv-error" role="alert">{error}</p>}
    </div>
  );
}
