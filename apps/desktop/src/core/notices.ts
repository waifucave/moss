// The bell in MOSS Code's window. At the top of its list the sessions that wait for the person, a press away, each there until it is answered;
// under them the engine's notices (the engine has things to tell the person that are neither a card nor a message): one small bell, docked outside the stage while an approval waits, only while there is something in it, with a small dot while a
// session waits or a notice is unseen (how many is in its tooltip, in what is read aloud and in the list). It opens a short list: each notice's sentence, where it is about and when, a dismiss for one and for all. Opening
// it marks them seen. Core code, plain DOM and no inline styles (the root's CSP); no colour of its own; every word is set as
// text, never as markup. The dot wears the person's own colour for this window (root.ts sets it). Draws in the main window only, never a surface's.
import { iconElement } from "@waifucave/moss-plugin-sdk/ui/icon-element";
import { toldIn, toldWords } from "@waifucave/moss-plugin-sdk/ui/bridge";
import type { Told } from "@waifucave/moss-protocol";
import type { Call, Translate } from "./pages";

/** A session that waits for the person (main's waiting.ts): `open` is where a press goes. */
export interface WaitingRow { id: string; open: string; title: string; since: number; side?: boolean; routine?: boolean }
export interface NoticeRow { id: string; text: string; told?: Told; warning?: string; reviewFolder?: true; where?: { computer?: string; folder?: string; file?: string; bot?: string }; at: number; count: number; more?: number; seen: boolean }

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  for (const c of children) e.append(c);
  return e;
}

/** A time beside a notice: `justNow` (the core's own word), minutes, the hour today, else the date. */
export function noticeTime(at: number, justNow: string, now: number = Date.now()): string {
  const d = now - at;
  if (d < 60_000) return justNow;
  if (d < 60 * 60_000) return `${Math.floor(d / 60_000)}m`;
  const then = new Date(at);
  if (then.toDateString() === new Date(now).toDateString()) return then.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return then.toLocaleDateString([], { month: "short", day: "numeric" });
}

/** A name shown as a value: in quotes, cut in the middle past `max` characters. Control characters and newlines become a
 *  space and a backslash or quote inside it is escaped, so a name that comes from another computer or folder (one containing
 *  `" was removed. "`) always reads as ONE quoted name. (Kept the same in apps/moss/src/shared/view.ts and
 *  apps/desktop/src/core/notices.ts: the two packages share no module.) */
export function asName(value: string, max = 40): string {
  const plain = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ");
  const chars = [...plain];
  const cut = chars.length <= max ? plain : `${chars.slice(0, Math.ceil((max - 1) / 2)).join("")}…${chars.slice(chars.length - Math.floor((max - 1) / 2)).join("")}`;
  return `"${cut.replace(/[\\"]/g, "\\$&")}"`;
}

/** What a notice is about as one plain line: the computer, folder, file and bot it names, each a quoted name. */
export function noticeWhere(w: NoticeRow["where"]): string {
  return [w?.computer, w?.folder, w?.file, w?.bot].filter((x): x is string => typeof x === "string" && x !== "").map((x) => asName(x)).join(" · ");
}

/** What the list's rows and count are, from what the engine answered: only well-formed rows, newest first. */
export function noticeRows(raw: unknown): NoticeRow[] {
  const list = (raw as { notices?: unknown } | undefined)?.notices;
  if (!Array.isArray(list)) return [];
  const rows: NoticeRow[] = [];
  for (const n of list) {
    const r = (n ?? {}) as Partial<NoticeRow> & { kind?: string };
    if (typeof r.id !== "string" || typeof r.text !== "string" || typeof r.at !== "number") continue;
    const review = (raw as { windows?: boolean }).windows === true && r.kind === "peer-folder-unchecked" && typeof r.where?.folder === "string" && r.where.folder !== "";
    const told = toldIn(r.told)?.text;
    rows.push({ id: r.id, text: r.text, ...(told === undefined ? {} : { told }), ...(typeof r.warning === "string" ? { warning: r.warning } : {}), ...(review ? { reviewFolder: true } : {}), ...(r.where !== undefined && typeof r.where === "object" ? { where: r.where } : {}), at: r.at, count: typeof r.count === "number" && r.count > 1 ? r.count : 1, ...(typeof r.more === "number" && r.more > 0 ? { more: r.more } : {}), seen: r.seen === true });
  }
  return rows.sort((a, b) => b.at - a.at);
}

/** The sessions that wait, from the same answer, in main's order. */
export function waitingRows(raw: unknown): WaitingRow[] {
  const list = (raw as { waiting?: unknown } | undefined)?.waiting;
  if (!Array.isArray(list)) return [];
  return list.flatMap((w) => {
    const r = (w ?? {}) as Partial<WaitingRow>;
    return typeof r.id === "string" && typeof r.open === "string" && typeof r.since === "number" ? [{ id: r.id, open: r.open, title: typeof r.title === "string" ? r.title : "", since: r.since, side: r.side === true, routine: r.routine === true }] : [];
  });
}

/** The hour it began to wait, with the day when that was another one. */
export function sinceTime(at: number, now: number = Date.now()): string {
  const then = new Date(at);
  const hour = { hour: "numeric", minute: "2-digit" } as const;
  return then.toDateString() === new Date(now).toDateString() ? then.toLocaleTimeString([], hour) : then.toLocaleString([], { month: "short", day: "numeric", ...hour });
}

/** Mounts the pill in `host` (the window's root); `refresh` reads the notices again (at start, and when the engine says they changed)
 *  and tells whether the read worked (a thrown or unusable answer is a miss). `retry` is for the engine's "ready" signal: it reads
 *  again only while no read has worked yet, so a first read that came too early is made up and a later one costs nothing. */
export function mountNotices(host: HTMLElement, t: Translate, call: Call): { refresh(): Promise<boolean>; retry(): Promise<void>; close(): void } {
  let worked = false;
  let open = false;
  let rows: NoticeRow[] = [];
  let waiting: WaitingRow[] = [];
  const reviews = new Map<string, "waiting" | "failed">();
  /** What the open list was already said to have shown, so a "seen" that fails isn't asked over and over. */
  const shown = new Set<string>();
  /** The list is open: what is in it is seen, also what arrives while it is. */
  const look = (): void => {
    const fresh = open ? rows.filter((r) => !r.seen && !shown.has(`${r.id} ${r.at}`)) : [];
    if (fresh.length === 0) return;
    for (const r of fresh) shown.add(`${r.id} ${r.at}`);
    void call("notices.seen", {}).then(refresh, refresh);
  };
  // Keep the actual pointer target attached while the seen event refreshes the list.
  // Removing it between pointerdown and pointerup loses the person's close click.
  const pill = el("button", { type: "button", class: "moss-notices__pill", "data-notices-row": "" });
  // The sidebar's button beside it has this size.
  pill.append(iconElement("bell", 20));
  const draw = (restore = host.contains(document.activeElement)): void => {
    // The list is drawn anew on every change: where the person had scrolled it to is kept.
    const scrolled = host.querySelector<HTMLElement>("[data-notices-list]");
    const at = scrolled?.scrollTop ?? 0;
    scrolled?.remove();
    const unseen = rows.filter((r) => !r.seen).length;
    host.hidden = rows.length + waiting.length === 0;
    if (host.hidden) { open = false; pill.remove(); return; }
    if (open) {
      const panel = el("section", { class: "moss-notices__panel", "aria-label": waiting.length > 0 ? t("notices.waiting") : t("notices.title"), "data-notices-list": "" });
      if (waiting.length > 0) {
        const asking = el("ul", { class: "moss-notices__list moss-notices__waiting", "aria-label": t("notices.waiting") });
        for (const w of waiting) {
          const meta = [w.side ? t("notices.side") : "", w.routine ? t("notices.since", { time: sinceTime(w.since) }) : noticeTime(w.since, t("notices.now"))].filter((x) => x !== "").join(" · ");
          const go = el("button", { type: "button", class: "moss-notices__go", "data-waiting-open": w.open }, el("span", { class: "moss-notices__text" }, w.title === "" ? t("notices.untitled") : w.title), el("span", { class: "moss-notices__meta" }, meta));
          go.addEventListener("click", () => { close(); void call("notices.open", { id: w.open }).catch(() => undefined); });
          asking.append(el("li", { "data-waiting-id": w.id }, go));
        }
        panel.append(el("header", { class: "moss-notices__head" }, el("h2", {}, t("notices.waiting"))), asking);
      }
      const list = el("ul", { class: "moss-notices__list" });
      for (const r of rows) {
        const meta = [noticeWhere(r.where), r.count > 1 ? t("notices.repeats", { count: r.count }) : "", r.more !== undefined ? t("notices.more", { count: r.more }) : "", noticeTime(r.at, t("notices.now"))].filter((x) => x !== "").join(" · ");
        const x = el("button", { type: "button", class: "moss-notices__x", "aria-label": t("notices.dismiss"), title: t("notices.dismiss"), "data-notice-dismiss": "" }, iconElement("close", 12));
        x.addEventListener("click", () => void call("notices.dismiss", { id: r.id }).then(refresh, refresh));
        const item = el("li", { class: "moss-notices__item", "data-notice-id": r.id }, el("p", { class: "moss-notices__text" }, toldWords(r.told, r.text, r.warning)), el("p", { class: "moss-notices__meta" }, meta), x);
        if (r.reviewFolder) {
          const state = reviews.get(r.id);
          const review = el("button", { type: "button", class: "moss-notices__review", "data-review-folder": "" }, t(state === "waiting" ? "notices.reviewing" : "notices.review-folder"));
          review.disabled = state === "waiting";
          review.addEventListener("click", async () => {
            reviews.set(r.id, "waiting");
            draw();
            try {
              await call("notices.reviewFolder", { id: r.id });
              reviews.delete(r.id);
              await refresh();
            } catch {
              reviews.set(r.id, "failed");
              draw();
            }
          });
          item.append(review);
          if (state === "failed") item.append(el("p", { class: "moss-notices__meta", role: "status" }, t("notices.review-failed")));
        }
        list.append(item);
      }
      const all = el("button", { type: "button", "data-notices-dismiss-all": "" }, t("notices.dismiss-all"));
      all.addEventListener("click", () => void call("notices.dismiss", {}).then(refresh, refresh));
      if (rows.length > 0) panel.append(el("header", { class: "moss-notices__head" }, el("h2", {}, t("notices.title"), " ", el("span", { class: "moss-notices__many", "data-notices-many": "" }, String(rows.length))), all), list);
      host.prepend(panel);
      panel.scrollTop = at;
    }
    const label = t("notices.row");
    const said = [waiting.length > 0 ? t("notices.waiting-row", { count: waiting.length }) : "", rows.length === 0 ? "" : unseen ? label + " (" + unseen + ")" : label].filter((x) => x !== "").join(", ");
    pill.title = said;
    pill.setAttribute("aria-label", said);
    pill.setAttribute("aria-expanded", String(open));
    pill.toggleAttribute("data-new", unseen > 0 || waiting.length > 0);
    pill.toggleAttribute("data-waits", waiting.length > 0);
    if (!pill.parentElement) host.append(pill);
    if (restore && document.activeElement !== pill) pill.focus({ preventScroll: true });
  };
  pill.addEventListener("click", () => {
    open = !open;
    draw();
    shown.clear();
    look();
  });
  host.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    open = false;
    draw();
  });
  const close = () => { if (open) { open = false; draw(false); } };
  document.addEventListener("pointerdown", event => {
    if (!host.contains(event.target as Node)) close();
  });
  // A click in the shell's iframe moves focus into a different document.
  window.addEventListener("blur", () => { if (document.activeElement?.tagName === "IFRAME") close(); });
  async function refresh(): Promise<boolean> {
    const answer = await call("notices.list", {}).catch(() => undefined);
    const ok = Array.isArray((answer as { notices?: unknown } | undefined)?.notices);
    if (ok) worked = true;
    rows = noticeRows(answer);
    waiting = waitingRows(answer);
    draw();
    look();
    return ok;
  }
  async function retry(): Promise<void> {
    if (!worked) await refresh();
  }
  return { refresh, retry, close };
}
