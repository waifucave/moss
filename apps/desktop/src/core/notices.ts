// The engine's notices in MOSS Code's window (the engine has things to tell the person that are neither a card nor a
// message): one small bell, docked outside the stage while an approval waits, only while there are notices, with a count while some are
// unseen. It opens a short list: each notice's sentence, where it is about and when, a dismiss for one and for all. Opening
// it marks them seen. Core code, plain DOM and no inline styles (the root's CSP); no colour of its own; every word is set as
// text, never as markup. Draws in the main window only, never a surface's: the island is for when no window is in front.
import type { Call, Translate } from "./pages";

export interface NoticeRow { id: string; text: string; where?: { computer?: string; folder?: string; file?: string; bot?: string }; at: number; count: number; more?: number; seen: boolean }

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
    const r = (n ?? {}) as Partial<NoticeRow>;
    if (typeof r.id !== "string" || typeof r.text !== "string" || typeof r.at !== "number") continue;
    rows.push({ id: r.id, text: r.text, ...(r.where !== undefined && typeof r.where === "object" ? { where: r.where } : {}), at: r.at, count: typeof r.count === "number" && r.count > 1 ? r.count : 1, ...(typeof r.more === "number" && r.more > 0 ? { more: r.more } : {}), seen: r.seen === true });
  }
  return rows.sort((a, b) => b.at - a.at);
}

/** Mounts the pill in `host` (the window's root); `refresh` reads the notices again (at start, and when the engine says they changed)
 *  and tells whether the read worked (a thrown or unusable answer is a miss). `retry` is for the engine's "ready" signal: it reads
 *  again only while no read has worked yet, so a first read that came too early is made up and a later one costs nothing. */
export function mountNotices(host: HTMLElement, t: Translate, call: Call): { refresh(): Promise<boolean>; retry(): Promise<void> } {
  let worked = false;
  let open = false;
  let rows: NoticeRow[] = [];
  // Keep the actual pointer target attached while the seen event refreshes the list.
  // Removing it between pointerdown and pointerup loses the person's close click.
  const pill = el("button", { type: "button", class: "moss-notices__pill", "data-notices-row": "" });
  const bell = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  bell.setAttribute("viewBox", "0 0 24 24");
  bell.setAttribute("aria-hidden", "true");
  const outline = document.createElementNS(bell.namespaceURI!, "path");
  outline.setAttribute("d", "M5.5 10a6.5 6.5 0 0 1 13 0c0 3.2.7 4.7 2 6.6a.9.9 0 0 1-.8 1.4H4.3a.9.9 0 0 1-.8-1.4c1.3-1.9 2-3.4 2-6.6ZM10 21q2 2 4 0M12 2v1");
  bell.append(outline);
  pill.append(bell);
  const draw = (restore = host.contains(document.activeElement)): void => {
    host.querySelector("[data-notices-list]")?.remove();
    const unseen = rows.filter((r) => !r.seen).length;
    host.hidden = rows.length === 0;
    if (rows.length === 0) { open = false; pill.remove(); return; }
    if (open) {
      const list = el("ul", { class: "moss-notices__list" });
      for (const r of rows) {
        const meta = [noticeWhere(r.where), r.count > 1 ? t("notices.repeats", { count: r.count }) : "", r.more !== undefined ? t("notices.more", { count: r.more }) : "", noticeTime(r.at, t("notices.now"))].filter((x) => x !== "").join(" · ");
        const x = el("button", { type: "button", class: "moss-notices__x", "aria-label": t("notices.dismiss"), title: t("notices.dismiss"), "data-notice-dismiss": "" }, "×");
        x.addEventListener("click", () => void call("notices.dismiss", { id: r.id }).then(refresh, refresh));
        list.append(el("li", { class: "moss-notices__item", "data-notice-id": r.id }, el("p", { class: "moss-notices__text" }, r.text), el("p", { class: "moss-notices__meta" }, meta), x));
      }
      const all = el("button", { type: "button", "data-notices-dismiss-all": "" }, t("notices.dismiss-all"));
      all.addEventListener("click", () => void call("notices.dismiss", {}).then(refresh, refresh));
      host.prepend(el("section", { class: "moss-notices__panel", "aria-label": t("notices.title"), "data-notices-list": "" }, el("header", { class: "moss-notices__head" }, el("h2", {}, t("notices.title")), all), list));
    }
    const label = t("notices.row");
    pill.title = label;
    pill.setAttribute("aria-label", unseen ? label + " (" + unseen + ")" : label);
    pill.setAttribute("aria-expanded", String(open));
    pill.querySelector("[data-notices-count]")?.remove();
    if (unseen > 0) pill.append(el("span", { class: "moss-notices__count", "data-notices-count": "" }, String(unseen)));
    if (!pill.parentElement) host.append(pill);
    if (restore && document.activeElement !== pill) pill.focus({ preventScroll: true });
  };
  pill.addEventListener("click", () => {
    open = !open;
    draw();
    if (open && rows.some(r => !r.seen)) void call("notices.seen", {}).then(refresh, refresh);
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
    draw();
    return ok;
  }
  async function retry(): Promise<void> {
    if (!worked) await refresh();
  }
  return { refresh, retry };
}
