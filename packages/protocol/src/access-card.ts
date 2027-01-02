// How a card that asks whether an app may be used is drawn (`Card.access`): the app's own icon, one question, one line where there is
// something to know, "Always allow" in view and the other answers behind "More options". Pure and shared: MOSS's own card page, MOSS Code's
// and the sealed frame its parts place draw the same, and the phones follow it.
import type { AccessKind } from "./approvals";
import { APP_ACCESS_FOREGROUND, APP_ACCESS_ID_PREFIX, APP_ACCESS_OWN_BROWSER, APP_ACCESS_QUESTION, APP_ACCESS_UNLOCK, QUESTION_BUTTON_ID, type UnlockAbout } from "./settings-list";

/** The control over the card's other answers. It answers nothing, so a part draws it itself. */
export const MORE_OPTIONS_TEXT = "More options";

/** What such a card says: its question, its one note, how far its first answer reaches (`Card.say.always`), and what stands for the app
 *  where the system gives no icon. */
export interface AccessCardSaid { kind: AccessKind; title: string; note?: string; reach?: string; mark: "app" | "pointer" | "browser" | "lock" | "question"; letter: string; /** The card in its two short lines (`shortAccessCardOf`): `title` is the question then, and this what the asker wants. */ short?: { line: string; /** What stays in view under it. */ open: string[]; /** What macOS asks, in its own words, on a card about a question of its: drawn apart from everything else. */ asks?: string; /** What stands behind the control. */ behind: string[] } }

const textOf = (v: unknown): string | undefined => {
  const f = v as { type?: unknown; text?: unknown } | undefined | null;
  return f?.type === "text" && typeof f.text === "string" ? f.text : undefined;
};

/** The app's name inside the engine's own question ("Allow Alpha to use TextEdit?", "Connect Linear?", "Set up Google?"): its first letter is the tile's. None in a question that
 *  asks something else about the person's browser ("Use MOSS's browser instead?"): the tile has the browser's mark then. */
const letterOf = (title: string): string => {
  const at = title.lastIndexOf(" to use "), connects = /^(?:Connect|Set up) (.+)\?$/.exec(title)?.[1];
  if (at < 0 && connects === undefined) return "";
  const name = connects ?? title.slice(at + 8).trim();
  return (Array.from(name.normalize("NFC")).find((c) => /[\p{L}\p{N}]/u.test(c)) ?? "?").toLocaleUpperCase("en");
};

/** Whether a card asks to unlock an environment's screen (engine: approvals/unlock-card.ts). */
export const isUnlockCard = (card: { accessRow?: unknown }): boolean => card.accessRow === `${APP_ACCESS_ID_PREFIX}${APP_ACCESS_UNLOCK}`;

/** Whether a card is about a question of macOS a bot needs answered (engine: approvals/question-card.ts). */
export const isQuestionCard = (card: { accessRow?: unknown }): boolean => card.accessRow === `${APP_ACCESS_ID_PREFIX}${APP_ACCESS_QUESTION}`;
/** Whether an answer on such a card is a button of macOS: its label stays as macOS has it, in any window. */
export const isQuestionButton = (card: { accessRow?: unknown }, option: string): boolean => isQuestionCard(card) && QUESTION_BUTTON_ID.test(option);
/** The heading over macOS's own words there. */
export const QUESTION_ASKS_TEXT = "macOS asks";

/** An access card's words, or `undefined` for any other card (it keeps its ordinary drawing). */
export function accessCardOf(card: { access?: unknown; accessRow?: unknown; say?: { always?: unknown }; fields: Readonly<Record<string, unknown>> }): AccessCardSaid | undefined {
  if (card.access !== "app" && card.access !== "foreground") return undefined;
  const title = textOf(card.fields.title);
  if (title === undefined) return undefined;
  const note = textOf(card.fields.reason), reach = card.say?.always;
  const mark = isUnlockCard(card) ? "lock" : isQuestionCard(card) ? "question" : card.access === "foreground" || card.accessRow === `${APP_ACCESS_ID_PREFIX}${APP_ACCESS_FOREGROUND}` ? "pointer"
    : card.accessRow === `${APP_ACCESS_ID_PREFIX}${APP_ACCESS_OWN_BROWSER}` ? "browser" : "app";
  return { kind: card.access, title, ...(note !== undefined && note !== "" ? { note } : {}), ...(typeof reach === "string" && reach !== "" ? { reach } : {}), mark, letter: letterOf(title) };
}

/** The same card in the engine's two short lines (`CardSay.title` and `line`), as MOSS draws it: the fields named in `acts` stay in view under
 *  them, each a plain line, and all else there is to know stands behind the control. An older engine's card stays as `accessCardOf` says it. */
export function shortAccessCardOf(card: Parameters<typeof accessCardOf>[0] & { say?: { always?: unknown; title?: unknown; line?: unknown; acts?: unknown; said?: unknown; words?: unknown; labels?: unknown } }): AccessCardSaid | undefined {
  const said = accessCardOf(card), say = card.say;
  if (said === undefined || typeof say?.title !== "string" || typeof say.line !== "string") return said;
  const names = (v: unknown): string[] => Array.isArray(v) ? v.filter((n): n is string => typeof n === "string") : [];
  const acts = names(say.acts), told = new Set(["title", "what", "computer", "source", ...names(say.said)]);
  const labels = (typeof say.labels === "object" && say.labels !== null ? say.labels : {}) as Record<string, unknown>;
  const lineOf = (name: string): string[] => {
    const text = textOf(card.fields[name]);
    if (text === undefined || text === "") return [];
    return [name === "reason" || acts.includes(name) || typeof labels[name] !== "string" ? text : `${labels[name] as string}: ${text}`];
  };
  // Who may open a whole Mac without a card is no small thing: it stands in view, where there is no other control.
  const reach = (said.mark === "lock" || said.mark === "question") && said.reach !== undefined ? [said.reach] : [];
  if (said.mark === "question") {
    const asks = textOf(card.fields.detail)?.replace(/^macOS: /, "");
    return { ...said, title: say.title, short: { line: say.line, open: [...lineOf("reason"), ...reach], ...(asks === undefined ? {} : { asks }), behind: [] } };
  }
  const behind = Object.keys(card.fields).filter((name) => !acts.includes(name) && (name === "reason" || !told.has(name))).flatMap(lineOf);
  return { ...said, title: say.title, short: { line: say.line, open: [...acts.flatMap(lineOf), ...reach], behind: [...behind, ...[reach.length > 0 ? undefined : said.reach, say.words].filter((t): t is string => typeof t === "string" && t !== "")] } };
}

/** The card's answers in view and the ones behind "More options" (`CardOption.more`), each in the engine's order. */
export function splitOptions<T extends { more?: boolean }>(options: readonly T[]): { shown: T[]; more: T[] } {
  return { shown: options.filter((o) => o.more !== true), more: options.filter((o) => o.more === true) };
}

/** Whether a small PNG, as `settings.icon` gives one. */
export const isIconPng = (v: unknown): v is string => typeof v === "string" && v.length <= 96_000 && v.startsWith("iVBORw0KGgo") && /^[A-Za-z0-9+/]+={0,2}$/.test(v);

/** The two marks, from MOSS's own icon set (plugin-sdk `icons.json`, 24 by 24, stroke 1.5; access-card.test.ts holds them to it). */
export const ACCESS_MARKS: Readonly<Record<"pointer" | "browser" | "lock" | "question", string>> = {
  pointer: "M5.15 3.7 L19.11 8.66 Q21.6 9.55 19.1 10.71 L17.27 11.56 Q15.9 12.2 16.96 13.27 L20.16 16.49 Q21.3 17.65 20.15 18.8 L18.8 20.15 Q17.65 21.3 16.49 20.16 L13.27 16.96 Q12.2 15.9 11.56 17.27 L10.71 19.1 Q9.55 21.6 8.68 19.1 L3.79 5.08 Q3.05 2.95 5.15 3.7 Z",
  lock: "M9 9.9 H15 C18.02 9.9 19.2 11.08 19.2 14.1 V16.7 C19.2 19.72 18.02 20.9 15 20.9 H9 C5.98 20.9 4.8 19.72 4.8 16.7 V14.1 C4.8 11.08 5.98 9.9 9 9.9 Z M8 9.9 V7.4 C8 1.9 16 1.9 16 7.4 V9.9 M12 14.2 V16.6",
  question: "M9.1 3.6 H14.9 Q20.6 3.6 20.6 9.1 V12.4 Q20.6 18 14.9 18 H12.76 Q11.3 18 10.03 18.72 L6.9 20.49 Q6 21 6 19.9 V17.2 Q3.4 15.8 3.4 12.4 V9.1 Q3.4 3.6 9.1 3.6 Z M9.7 9 C10 6 14.8 6.25 14.45 9 C14.2 10.7 12.05 10.25 12.05 11.85 M12.05 14.9 V14.95",
  browser: "M9 3.65 H15 C18.85 3.65 20.35 5.15 20.35 9 V15 C20.35 18.85 18.85 20.35 15 20.35 H9 C5.15 20.35 3.65 18.85 3.65 15 V9 C3.65 5.15 5.15 3.65 9 3.65 Z M3.65 9.5 H20.35 M7.25 6.65 H7.35 M10.75 6.65 H10.85",
};
const markSvg = (path: string): string => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;

/** The app's icon, or its tile. */
const iconHtml = (said: AccessCardSaid, icon: string | undefined, esc: (t: string) => string): string =>
  isIconPng(icon) ? `<img class="access-icon" alt="" src="data:image/png;base64,${icon}">`
    : `<span class="access-icon access-tile" aria-hidden="true">${said.mark === "app" && said.letter !== "" ? esc(said.letter) : markSvg(ACCESS_MARKS[said.mark === "pointer" || said.mark === "lock" || said.mark === "question" ? said.mark : "browser"])}</span>`;

/** The icon, the question, the note and how far Always allow reaches: `escape` is the page's one text rule (`sealedEscape`) and `esc` its HTML escape. */
export function accessCardHtml(said: AccessCardSaid, input: { icon?: string; escape: (text: string) => string; esc: (text: string) => string; /** The engine's fixed words in the window's language. */ word?: (text: string) => string }): string {
  const word = input.word ?? ((t: string) => t);
  const text = (t: string): string => input.esc(input.escape(word(t)));
  const lines = said.short !== undefined ? said.short.open : [said.note, said.reach], asks = said.short?.asks;
  const note = (line: string | undefined): string => (line === undefined ? "" : `<p class="access-note">${text(line)}</p>`);
  // macOS's words in a box of their own, as they are: what the bot says stands before it, what MOSS says after.
  const box = asks === undefined ? "" : `<div class="access-asks"><p class="access-asks-head">${text(QUESTION_ASKS_TEXT)}</p><p class="access-asks-words">${input.esc(input.escape(asks))}</p></div>`;
  return `<section class="access" data-access="${said.kind}">${iconHtml(said, input.icon, input.esc)}<div class="access-words"><p class="access-ask">${text(said.title)}</p>${said.short === undefined ? "" : `<p class="access-line">${text(said.short.line)}</p>`}${asks === undefined ? lines.map(note).join("") : `${lines.slice(0, lines.length - (said.reach === undefined ? 0 : 1)).map(note).join("")}${box}${note(said.reach)}`}</div></section>`;
}

/** What stands behind the control of a card in two short lines; empty where there is nothing. */
export const accessBehindHtml = (said: AccessCardSaid, input: { escape: (text: string) => string; esc: (text: string) => string; word?: (text: string) => string }): string =>
  (said.short?.behind ?? []).map((line) => `<p class="access-note">${input.esc(input.escape(input.word?.(line) ?? line))}</p>`).join("");

/** The look, in the page's own tokens (`--seal-*`, the card's own `--moss-card-*`). The other answers sit in a closed `details`, whose summary
 *  shares the first row with the answer in view. */
export const ACCESS_CARD_CSS = `
.access { display: flex; align-items: center; gap: 12px; min-width: 0 }
.access-icon { flex: none; box-sizing: border-box; width: 36px; height: 36px; object-fit: contain }
.access-tile { display: flex; align-items: center; justify-content: center; border-radius: 9px; font-weight: 600; font-size: 17px; color: var(--moss-card-text, var(--seal-text)); background: color-mix(in srgb, var(--moss-card-text, var(--seal-text)) 10%, transparent) }
.access-words { min-width: 0 }
.access-ask { margin: 0; font-weight: 600; font-size: 1.04em }
.access-line { margin: 2px 0 0 }
.access-rest > .access-note { flex: 1 0 100%; margin: 0 }
.access-note { margin: 2px 0 0; font-size: 0.88em; color: var(--moss-card-muted, var(--seal-muted)) }
.access-asks { margin: 8px 0; padding: 8px 10px; border: 1px solid color-mix(in srgb, var(--moss-card-text, var(--seal-text)) 18%, transparent); border-radius: 10px }
.access-asks-head { margin: 0 0 2px; font-size: 0.82em; font-weight: 600; color: var(--moss-card-muted, var(--seal-muted)) }
.access-asks-words { margin: 0; overflow-wrap: anywhere }
/* The app's own page of the card: only as tall as it is, with no rule between the question and the answers. */
.own-access { min-height: 0; gap: 12px }
.own-access .own-foot { margin-top: 0; padding-top: 0; border-top: 0 }
.own-access .state { margin-top: 6px }
.own-access .state:empty { display: none }
.access-answers { display: grid; grid-template-columns: 1fr auto; align-items: start }
.access-shown { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; grid-column: 2; grid-row: 1; z-index: 1 }
/* A question of macOS: its buttons stand together, and MOSS's own answers after them, a little apart where they come under them. */
.access-shown:has(> .access-of) { gap: 16px 8px }
.access-of { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; min-width: 0 }
.own .seal-button[data-own="yes"] { background: var(--seal-control); color: var(--seal-text) }
/* Beside "More options" two answers stand under each other where a row is too narrow. */
.access-more ~ .access-shown { max-width: calc(100vw - 154px) }
.access-more { grid-column: 1 / -1; grid-row: 1; min-width: 0 }
.access-more > summary { display: inline-flex; align-items: center; min-height: 32px; list-style: none; cursor: pointer; color: var(--seal-muted) }
.access-more > summary::-webkit-details-marker { display: none }
.access-more > summary::after { content: ""; width: 5px; height: 5px; margin: -3px 0 0 8px; border: solid currentColor; border-width: 0 1.5px 1.5px 0; transform: rotate(45deg) }
.access-more[open] > summary::after { margin-top: 3px; transform: rotate(225deg) }
.access-rest { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; padding-top: 10px }
`;

/** The answers in view. Of a question of macOS: macOS's buttons, then MOSS's own ("Always allow", "Not now"), each kind in its own group. */
export function accessShownHtml<T extends { id: string }>(shown: readonly T[], asks: boolean, button: (o: T) => string): string {
  if (!asks) return shown.map(button).join("\n");
  const of = (mac: boolean): string => { const some = shown.filter((o) => QUESTION_BUTTON_ID.test(o.id) === mac); return some.length === 0 ? "" : `<div class="access-of">${some.map(button).join("\n")}</div>`; };
  return of(true) + of(false);
}

/** The icons an app's main process holds for such cards: asked for once when a card arrives, so the page is drawn with it at once. An icon is
 *  the same for every card about that app; one the environment doesn't have is asked for again with the next card. */
export class AccessIcons {
  readonly #held = new Map<string, string>();
  readonly #asked = new Map<string, Promise<void>>();
  constructor(private readonly ask: (computer: string, id: string) => Promise<unknown>) {}

  static #key(card: { accessRow?: unknown; computer?: unknown }): string | undefined {
    return typeof card.accessRow === "string" && typeof card.computer === "string" ? `${card.computer}\n${card.accessRow}` : undefined;
  }

  /** Starts asking for a card's icon; any other card asks nothing. */
  want(card: { accessRow?: unknown; computer?: unknown }): void {
    const key = AccessIcons.#key(card);
    if (key === undefined || this.#held.has(key) || this.#asked.has(key)) return;
    const [computer, id] = key.split("\n") as [string, string];
    this.#asked.set(key, Promise.resolve().then(() => this.ask(computer, id)).then((png) => {
      if (!isIconPng(png)) return;
      this.#held.set(key, png);
      if (this.#held.size > 64) this.#held.delete(this.#held.keys().next().value!);
    }).catch(() => { /* the card shows its tile */ }).finally(() => { this.#asked.delete(key); }));
  }

  of(card: { accessRow?: unknown; computer?: unknown }): string | undefined {
    const key = AccessIcons.#key(card);
    return key === undefined ? undefined : this.#held.get(key);
  }

  /** Waits for an icon that is on its way, a moment at most: a card never stays away for its picture. */
  async ready(card: { accessRow?: unknown; computer?: unknown }, ms = 400): Promise<void> {
    const key = AccessIcons.#key(card);
    const on = key === undefined ? undefined : this.#asked.get(key);
    if (on === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([on, new Promise<void>((done) => { timer = setTimeout(done, ms); })]);
    clearTimeout(timer);
  }
}

/** What an app's main process knows of the cards that ask to unlock a screen: whether one has a field for the password (`unlock.about`), read once when
 *  the card arrives. The password itself is never here. */
export class UnlockEntries {
  readonly #held = new Map<string, UnlockAbout>();
  readonly #asked = new Map<string, Promise<void>>();
  constructor(private readonly ask: (cardId: string) => Promise<UnlockAbout | null | undefined>) {}

  want(card: { id?: unknown; accessRow?: unknown }): void {
    const id = card.id;
    if (typeof id !== "string" || !isUnlockCard(card) || this.#held.has(id) || this.#asked.has(id)) return;
    this.#asked.set(id, Promise.resolve().then(() => this.ask(id)).then((about) => {
      if (about === null || about === undefined) return;
      this.#held.set(id, about);
      if (this.#held.size > 64) this.#held.delete(this.#held.keys().next().value!);
    }).catch(() => { /* drawn without its field: the engine asks again */ }).finally(() => { this.#asked.delete(id); }));
  }
  /** What the field is drawn with, on a card that has one. */
  fieldOf(cardId: string): UnlockField | undefined {
    const about = this.#held.get(cardId);
    return about?.field === true ? { computer: about.computer, kept: about.kept === true } : undefined;
  }
  async ready(card: { id?: unknown }, ms = 3_000): Promise<void> {
    const on = typeof card.id === "string" ? this.#asked.get(card.id) : undefined;
    if (on === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([on, new Promise<void>((done) => { timer = setTimeout(done, ms); })]);
    clearTimeout(timer);
  }
}

/** The environment whose password it is, and whether it keeps one already, so that "Always allow" can go without. */
export interface UnlockField { computer: string; kept: boolean }
type Word = (text: string) => string;
const same: Word = (t) => t;
export const unlockFieldLabel = (computer: string, word = same): string => word("Password for {computer}").replace("{computer}", () => computer);
export const unlockKeptNote = (computer: string, word = same): string => word("Always allow needs no password: {computer} keeps one.").replace("{computer}", () => computer);
export const unlockEmptyText = (computer: string, word = same): string => word("Enter {computer}'s password first.").replace("{computer}", () => computer);
/** Where a card with that field stands in a place that can't take the password. */
export const UNLOCK_OWN_CARD_ONLY = "this card takes a password: answer it on MOSS's own card";

/** The field, on the app's own page of the card. The page's script reads it at the press alone. */
export function unlockEntryHtml({ computer, kept }: UnlockField, input: { escape: (text: string) => string; esc: (text: string) => string; word?: Word }): string {
  const text = (t: string): string => input.esc(input.escape(t));
  return `<div class="unlock-entry" data-empty="${text(unlockEmptyText(computer, input.word))}"${kept ? ' data-kept="yes"' : ""}><label>${text(unlockFieldLabel(computer, input.word))}<input type="password" class="unlock-password" maxlength="1024" autocomplete="new-password" autocapitalize="off" spellcheck="false" autofocus></label>${kept ? `
<p class="unlock-kept">${text(unlockKeptNote(computer, input.word))}</p>` : ""}</div>`;
}
export const UNLOCK_ENTRY_CSS = `
.unlock-entry { display: grid; gap: 6px; margin: 0 0 12px }
.unlock-entry label { display: grid; gap: 4px; font-size: 0.88em; color: var(--moss-card-muted, var(--seal-muted)) }
.unlock-password { box-sizing: border-box; width: 100%; height: 34px; padding: 0 10px; border: 1px solid color-mix(in srgb, var(--seal-text) 22%, transparent); border-radius: 9px; background: color-mix(in srgb, var(--seal-text) 5%, transparent); color: var(--seal-text); font: inherit; font-size: 15px; outline: none }
.unlock-password:focus-visible { border-color: color-mix(in srgb, var(--seal-text) 60%, transparent) }
.unlock-kept { margin: 0; font-size: 0.88em; color: var(--moss-card-muted, var(--seal-muted)) }
`;
/** In the page's script: what the field holds at an approve's press (`null`: no field, or none needed for that answer; `undefined`: empty, and the page says so), and after a refusal. */
export const UNLOCK_ENTRY_SCRIPT = `
  const unlockEntry = () => document.querySelector(".unlock-entry");
  const unlockGiven = (option) => {
    const box = unlockEntry();
    if (box === null) return null;
    const field = box.querySelector(".unlock-password");
    if (field.value === "" && option === "always" && box.dataset.kept === "yes") return null;
    if (field.value === "") { const hint = document.querySelector(".state"); if (hint !== null) hint.textContent = box.dataset.empty; field.focus(); return undefined; }
    return { password: field.value };
  };
  // Emptied as it is sent, and when the card goes.
  const unlockEmpty = () => { const field = unlockEntry()?.querySelector(".unlock-password"); if (field) field.value = ""; };
  addEventListener("pagehide", unlockEmpty);
  const unlockOver = (accepted) => { if (!accepted) unlockEntry()?.querySelector(".unlock-password")?.focus(); };
  // Return in the field presses the first answer, Unlock once (the browser's own click on the form's button); the form itself goes nowhere.
  document.addEventListener("submit", (e) => e.preventDefault(), true);`;
/** What an app's main process sends for it, checked: never logged, kept or put in an error. Whether it is kept is the answer's to say (`keep` is there for an
 *  engine from before "Always allow"). */
export function unlockGivenOf(v: unknown): { password: string; keep: false } | undefined {
  const o = v as { password?: unknown } | null;
  return typeof o === "object" && o !== null && typeof o.password === "string" && o.password !== "" && o.password.length <= 1024 ? { password: o.password, keep: false } : undefined;
}
