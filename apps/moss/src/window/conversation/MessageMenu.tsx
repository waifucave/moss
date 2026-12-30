import { windowText } from "../window-text";
// A message under the right button: it is lifted over the darkened window, with the reactions over it and what can be done with it under it,
// as a held one on the iPad and the iPhone. One bubble, one file or one list at a time.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { copyText, MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import type { HeldBubble } from "../../shared/view";
import { bridge } from "../bridge";

/** What was pressed: which message it is of, which piece of it (`at`, as the engine names it), what that says, and what of it is copied. */
export interface Held { message: string; at: string; key: string; says: string; /** Which bubble a reply answers; none where the message is one. */ on?: HeldBubble; words: string; mine: boolean; piece: HTMLElement; /** The link under the pointer: what can be done with that, not with the message. */ link?: string; file?: { name: string; n: number; seq: number } }

const PIECE = ".bubble, .reply-files__chip, .basic-reply:not([data-part=photos])";
/** Every piece of a message that has a name: photos too, which can't be held. */
const NAMED = ".bubble, .reply-files__chip, .basic-reply";
/** Every piece of a message by its name, as the engine has it: the nth one of its words from "0" (`replyPieces`), a file by its number ("f1"). */
export function piecesOf(row: Element): [name: string, piece: HTMLElement][] {
  let n = 0;
  return [...row.querySelectorAll<HTMLElement>(NAMED)].filter((p) => p.parentElement?.closest(NAMED) === null).map((p) => [p.dataset.file ?? String(n++), p]);
}

/** What a piece says for the line of a reply to it, and for the bot: its words, and a table, a map and choices say what they are first. */
function inReply(piece: HTMLElement, says: string): string {
  const all = (of: string): string => [...piece.querySelectorAll<HTMLElement>(of)].map((e) => e.innerText.trim()).join(", ");
  const table = piece.querySelector("table"), words = piece.dataset.part === "choices" ? `Choices: ${all("li")}` : piece.dataset.part === "map" ? `Map: ${all(".basic-session__words > .basic-session__name")}`
    : table !== null ? `Table: ${[...table.rows].map((r) => [...r.cells].map((c) => c.innerText.trim()).join(", ")).join("\n")}` : piece.querySelector("pre")?.innerText.trim() ?? says;
  return words.slice(0, 300).toWellFormed();
}

/** The piece under the pointer. `chosen`: words that were selected before the press. */
export function heldAt(target: EventTarget, chosen: string): Held | undefined {
  if (!(target instanceof Element)) return undefined;
  const row = target.closest<HTMLElement>("[data-message]"), message = row?.dataset.message;
  if (row === null || message === undefined) return undefined;
  const pieces = piecesOf(row), [at, piece] = pieces.find(([, p]) => p.contains(target)) ?? [];
  if (at === undefined || piece === undefined || !piece.matches(PIECE)) return undefined;
  const { n, seq } = piece.dataset, link = target.closest<HTMLAnchorElement>("a.cl-conv-md__link[title], a.bubble__link[title]")?.getAttribute("href");
  const words = piece.matches(".reply-files__chip") ? piece.title : piece.innerText.replace(/\n{3,}/g, "\n\n").trim();
  return { message, at, key: `${message}/${at}`, says: words, ...(pieces.length > 1 || at.startsWith("f") ? { on: { piece: at, words: inReply(piece, words) } } : {}), words: chosen !== "" && words.includes(chosen) ? chosen : words, mine: row.matches(".bubble-row--user"), piece, ...(typeof link === "string" && /^https?:/i.test(link) ? { link } : {}),
    ...(n !== undefined && seq !== undefined ? { file: { name: piece.title, n: Number(n), seq: Number(seq) } } : {}) };
}

const FIRST = ["❤️", "👍", "👎", "😂", "‼️", "✅"];
const MORE = [..."😀😄😅🥹😊😍😘😎🤔🙄😴😢😭😡🤯🥳🙏👏👌🤝💪👀🎉🔥✨💡⭐️💯🚀🤷".matchAll(/\p{Extended_Pictographic}\uFE0F?/gu)].map(([e]) => e);
/** What a reaction on the piece takes under it. */
const markOf = (piece: HTMLElement): number => (piece.dataset.reaction === undefined ? 0 : 10);
const GAP = 8, BAR = 46, SIDE = 10;

export function MessageMenu({ held, bot, kept, chosen, onReact, onReply, onClose, onCopied }: { held: Held; bot: string; /** A copy made here: nothing, or why it wrote nothing. */ onCopied: (why: string | undefined) => void; /** The environment keeps reactions to it and what answers it: only then are they offered. */ kept: boolean; /** The reaction it has. */ chosen?: string; onReact: (emoji: string) => void; /** `by`: how far down the piece was moved. */ onReply: (by: number) => void; onClose: () => void }) {
  const layer = useRef<HTMLDivElement>(null), slot = useRef<HTMLDivElement>(null), menu = useRef<HTMLDivElement>(null);
  const [from] = useState(() => held.piece.getBoundingClientRect());
  const [at, setAt] = useState<{ y: number; scale: number }>(), [more, setMore] = useState(false), [leaving, setLeaving] = useState<"back" | "over">();
  // `over`: the thread takes the piece from where it is.
  const close = useCallback((how: "back" | "over" = "back"): void => { setLeaving(how); setTimeout(onClose, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 160); }, [onClose]);
  useLayoutEffect(() => {
    // Over everything, the bots and the top bar too, and still drawn with the conversation's own styles.
    layer.current?.showPopover();
    const copy = held.piece.cloneNode(true) as HTMLElement;
    copy.inert = true; copy.style.margin = "0"; copy.style.width = `${Math.ceil(from.width) + 1}px`; copy.style.maxWidth = "none"; copy.style.boxSizing = "border-box";
    slot.current?.replaceChildren(copy);
    // "Edited" under it goes with it: the menu stands there.
    const away = [held.piece, held.piece.closest("[data-message]")?.querySelector<HTMLElement>(".bubble-edited")].filter((e) => e != null);
    for (const e of away) e.style.visibility = "hidden";
    const under = (menu.current?.offsetHeight ?? 80) + markOf(held.piece), room = innerHeight - 2 * SIDE - BAR - under - 2 * GAP;
    const scale = Math.min(1, Math.max(0.2, room / from.height));
    setAt({ scale, y: Math.min(Math.max(from.top, SIDE + BAR + GAP), innerHeight - SIDE - under - GAP - from.height * scale) });
    menu.current?.querySelector("button")?.focus({ preventScroll: true });
    return () => { for (const e of away) e.style.visibility = ""; };
  }, [held, from]);
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key !== "Escape" && e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault(); e.stopPropagation();
      if (e.key === "Escape") { close(); return; }
      const all = [...(menu.current?.querySelectorAll("button") ?? [])], i = all.indexOf(document.activeElement as HTMLButtonElement);
      all[(i + (e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("resize", onClose);
    return () => { window.removeEventListener("keydown", key, true); window.removeEventListener("resize", onClose); };
  }, [close, onClose]);
  const y = at?.y ?? from.top, scale = at?.scale ?? 1;
  const edge: CSSProperties = held.mine ? { right: Math.max(SIDE, innerWidth - from.right) } : { left: Math.max(SIDE, from.left) };
  const emoji = (e: string): ReactNode => <button key={e} type="button" aria-label={windowText("moss.bots.named.react", { emoji: e })} aria-pressed={chosen === e} onClick={() => { onReact(e); close(); }}>{e}</button>;
  const reveal = (f: NonNullable<Held["file"]>): void => { const door = bridge(); void (door.openReplyFile !== undefined ? door.openReplyFile(bot, f.seq, f.n, "reveal") : door.openShown?.({ bot, name: f.name, kind: "file", seq: f.seq, n: f.n }, "reveal")); };
  const act = (what: () => void) => () => { what(); close(); };
  // The menu goes as it is pressed: a copy that wrote nothing is said by the conversation's own line.
  const copy = (text: string): void => void copyText(text).then((ok) => onCopied(ok ? undefined : windowText("moss.bots.notCopied")));
  return (
    <div ref={layer} popover="manual" className="held" role="dialog" aria-label={windowText("moss.bots.message")} data-mine={held.mine || undefined} data-leaving={leaving}
      onPointerDown={(e) => { if (!(e.target instanceof Element) || e.target.closest(".held__bar, .held__menu") === null) close(); }} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}>
      <div ref={slot} className={`held__piece bubble-row bubble-row--${held.mine ? "user" : "bot"}`} aria-hidden="true" style={{ left: held.mine ? from.right - from.width * scale : from.left, top: from.top, translate: `0 ${y - from.top}px`, scale: String(scale) }} />
      {kept && held.link === undefined ? <div className="held__bar" data-more={more || undefined} role="group" aria-label={windowText("moss.bots.reactions")} style={{ ...edge, bottom: innerHeight - y + GAP, maxHeight: Math.max(BAR, y - GAP - SIDE) }}>
        {FIRST.map(emoji)}
        <button type="button" className="held__other" aria-label={windowText("moss.bots.anotherReaction")} title={windowText("moss.bots.anotherReaction")} aria-expanded={more} onClick={() => setMore((m) => !m)}><MossIcon name="smile" size={22} /></button>
        {more ? MORE.map(emoji) : null}
      </div> : null}
      <div ref={menu} className="held__menu" role="menu" style={{ ...edge, top: y + from.height * scale + GAP + markOf(held.piece) }}>
        {held.link !== undefined ? <>
          <p title={held.link}>{held.link.replace(/^https?:\/\//, "")}</p>
          <button type="button" role="menuitem" onClick={act(() => void bridge().openLink(held.link!))}><MossIcon name="browser" size={18} />{windowText("moss.bots.openInBrowser")}</button>
          <button type="button" role="menuitem" onClick={act(() => copy(held.link!))}><MossIcon name="copy" size={18} />{windowText("moss.bots.copyLink")}</button>
        </> : <>
        {kept ? <button type="button" role="menuitem" onClick={() => { onReply(y - from.top); close("over"); }}><MossIcon name="reply" size={18} />{windowText("moss.bots.reply")}</button> : null}
        <button type="button" role="menuitem" onClick={act(() => copy(held.words))}><MossIcon name="copy" size={18} />{windowText("moss.bots.copy")}</button>
        {held.file !== undefined && (bridge().openReplyFile ?? bridge().openShown) !== undefined ? <button type="button" role="menuitem" onClick={act(() => reveal(held.file!))}><MossIcon name="folder" size={18} />{windowText("moss.bots.showInFolder")}</button> : null}
        </>}
      </div>
    </div>
  );
}

/** The person's reactions on the pieces of one message, each on its piece's lower outer corner. */
export function Reactions({ message, all, onRemove }: { message: string; all: Readonly<Record<string, string>>; onRemove: (key: string) => void }) {
  const first = useRef<HTMLButtonElement>(null);
  const mine = Object.entries(all).filter(([key]) => key.startsWith(`${message}/`));
  const name = (key: string): string => `--piece-${key.replace(/[^\w]/g, "-")}`;
  // A reply's pieces come and change after it is drawn (its words are laid out a moment later, and written again): then each is found again.
  useLayoutEffect(() => {
    // (The row they stand in: its own ref isn't set yet when they are drawn with it.)
    const el = first.current?.parentElement;
    if (el == null) return;
    let on: HTMLElement[] = [];
    const off = (): void => { for (const p of on) { p.style.removeProperty("anchor-name"); p.style.marginBottom = ""; } on = []; };
    const place = (): void => {
      off();
      const pieces = new Map(piecesOf(el));
      for (const [key] of mine) {
        const p = pieces.get(key.slice(message.length + 1));
        if (p === undefined) continue;
        p.style.setProperty("anchor-name", name(key)); p.style.marginBottom = "16px"; on.push(p);
      }
    };
    place();
    const watch = new MutationObserver(place);
    watch.observe(el, { childList: true, subtree: true });
    return () => { watch.disconnect(); off(); };
  });
  return <>{mine.map(([key, e], i) => <button key={key} ref={i === 0 ? first : undefined} type="button" data-of={key.slice(message.length + 1)} className="reaction reaction--own" style={{ positionAnchor: name(key) } as CSSProperties} title={windowText("moss.bots.takeItAway")} aria-label={windowText("moss.bots.named.undoReaction", { emoji: e })} onClick={() => onRemove(key)}>{e}</button>)}</>;
}

/** The right button over a conversation. A press of it can select the word under it: what was selected before is what counts. */
export function useHeld(): { held: Held | undefined; let: () => void; on: { onPointerDownCapture: (e: { button: number }) => void; onContextMenuCapture: (e: MouseEvent) => void } } {
  const [held, setHeld] = useState<Held>(), before = useRef("");
  return { held, let: useCallback(() => setHeld(undefined), []), on: {
    onPointerDownCapture: (e) => { if (e.button === 2 || e.button === 0) before.current = getSelection()?.toString().trim() ?? ""; },
    onContextMenuCapture: (e) => {
      const now = heldAt(e.target, before.current);
      if (now === undefined) return;
      e.preventDefault(); e.stopPropagation();
      if (before.current === "") getSelection()?.removeAllRanges();
      setHeld(now);
    },
  } };
}
