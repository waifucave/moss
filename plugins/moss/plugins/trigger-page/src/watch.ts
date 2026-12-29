// The pages the routines here watch: each is looked at when it is due, one at a time, and its routine runs when what it watches is different.
import { readFields, summaryOf, type BrowserWatch, type PageFields } from "./fields";
import type { NetApi } from "@waifucave/moss-plugin-sdk";
import { inBrowser, lookAt, REST_MS, type Failure, type Look, type PageFetch, type Seen } from "./look";
import { PART_MAX, excerpt, partOf, placesOf, telling, type Noise } from "./text";

/** The most pages watched on one environment. */
export const PAGES_MAX = 30;
/** A second look a minute after the first tells what changes by itself. */
export const SECOND_LOOK_MS = 60_000;
/** A look serves every routine on the page for so long. */
const SHARED_MS = 4 * 60_000;
const BROWSER_MS = 30 * 60_000;
const POWER_CHECK_MS = 60_000;
/** From when on the bot hears that a page can't be read, and, where it is the connection, later. */
export const UNREAD_MS = 6 * 3_600_000;
export const UNREACHED_MS = 24 * 3_600_000;
/** What a routine watched is kept so long after it stopped (paused, or its file moved for a moment). */
const KEPT_MS = 30 * 86_400_000;
const SIDE_MAX = 4_000;

/** What is kept of a watch, over restarts. */
export interface Kept {
  url: string; part?: string;
  /** What it read last: the part, or (a whole page) its lines. `null`: the part's words weren't on the page. */
  text: string | null | string[];
  /** Display metadata only. Changes beyond the saved prefix never wake a routine. */
  partOmitted?: number;
  etag?: string; modified?: string;
  at: number; noise?: Noise; second?: true;
  browser?: true; bot?: string;
  failing?: { since: number; told?: true }; restUntil?: number;
  gone?: number;
}
interface Watch { fields: PageFields; timer?: () => void; waiting?: boolean; browser: boolean }
export interface PageWatchOptions {
  fetch: PageFetch;
  page?: NetApi["page"];
  now(): number;
  /** Calls `fn` after so long; the answer takes it back. */
  after(ms: number, fn: () => void): () => void;
  fire(routine: string, text: string): Promise<void>;
  kept: { read(): Record<string, Kept>; write(all: Record<string, Kept>): void };
  log?(line: string): void;
}

const oneLine = (s: string): string => s.replace(/\s*\n\s*/g, " · ").replace(/^#+ /, "").replace(/ · #+ /g, " · ");
const cut = (s: string): string => excerpt(s, SIDE_MAX);
const same = (f: PageFields, k: Kept | undefined): k is Kept => k !== undefined && k.url === f.url && k.part === f.part && k.bot === f.watch?.bot;
const raised = (f: PageFields): PageFields => ({ ...f, everyMs: Math.max(f.everyMs, BROWSER_MS) });
const watchKey = (f: PageFields): string => JSON.stringify([f.url, f.part, f.watch?.bot]);

export class PageWatch {
  readonly #o: PageWatchOptions;
  readonly #watches = new Map<string, Watch>();
  readonly #kept: Record<string, Kept>;
  readonly #recent = new Map<string, { at: number; look: Promise<Look> }>();
  readonly #rendered = new Map<string, { at: number; look: Promise<Seen | Failure> }>();
  /** The check and the arm are separate calls. Only the part that needed a browser uses it. */
  readonly #checked = new Map<string, number>();
  readonly #stop = new AbortController();
  #turn: Promise<unknown> = Promise.resolve();

  constructor(o: PageWatchOptions) {
    this.#o = o;
    this.#kept = o.kept.read();
    for (const [id, k] of Object.entries(this.#kept)) if (k.gone !== undefined && o.now() - k.gone > KEPT_MS) delete this.#kept[id];
  }

  /** Whether a page can be watched, and what it says now; throws with why it can't. */
  async check(fields: Record<string, unknown>, watch?: BrowserWatch): Promise<{ summary: string; says: string }> {
    const f = readFields(fields, watch);
    this.#room(f.url);
    const look = await this.#look(f);
    if (look !== "same" && "why" in look && look.battery) throw new Error(`The page can't be checked: ${look.why}. Try again when it's plugged in.`);
    if (look !== "same" && "why" in look && look.signIn) throw new Error(`The page can't be watched. ${look.why}.`);
    if (look === "same" || "why" in look) throw new Error(`The page can't be watched: ${look === "same" ? "it gave no text" : look.why}. A routine that runs every few hours can open it with your own tools instead.`);
    const text = f.part === undefined ? undefined : partOf(look.lines, f.part);
    if (f.part !== undefined && text === undefined) throw new Error(`The words “${f.part}” aren't on the page as MOSS reads it (without menus and footers). Copy words that are, or leave \`part\` out. A routine that runs every few hours can open the page with your own tools instead.`);
    const says = text === undefined ? `The whole page is watched, ${look.lines.length} lines of text; name a \`part\` if only one matters.` : `The part reads now: ${excerpt(oneLine(text), 1_000)}`;
    const now = this.#o.now();
    for (const [key, until] of this.#checked) if (until <= now) this.#checked.delete(key);
    if (!look.browser) { this.#checked.delete(watchKey(f)); return { summary: summaryOf(f), says }; }
    this.#checked.set(watchKey(f), now + SHARED_MS);
    const note = f.everyMs < BROWSER_MS ? "This page needs a browser, so it is looked at every 30 minutes." : "This page needs a browser.";
    return { summary: summaryOf(raised(f)), says: `${note} It waits on battery power. ${says}` };
  }

  arm(routine: string, fields: Record<string, unknown>, watch?: BrowserWatch): { summary: string } {
    const f = readFields(fields, watch);
    this.#watches.get(routine)?.timer?.();
    this.#watches.delete(routine);
    this.#room(f.url);
    const had = this.#kept[routine];
    const browser = !!f.watch || (same(f, had) && had.browser === true) || (this.#checked.get(watchKey(f)) ?? 0) > this.#o.now();
    const w: Watch = { fields: browser ? raised(f) : f, browser };
    this.#watches.set(routine, w);
    if (!same(f, had)) delete this.#kept[routine];
    else if (had.gone !== undefined) { delete had.gone; this.#save(); }
    this.#next(routine, w);
    return { summary: summaryOf(w.fields) };
  }

  /** (What it read last stays for a while: a paused one that goes on compares with it.) */
  disarm(routine: string): void {
    this.#watches.get(routine)?.timer?.();
    this.#watches.delete(routine);
    const k = this.#kept[routine];
    if (k !== undefined) { k.gone = this.#o.now(); this.#save(); }
  }

  close(): void {
    this.#stop.abort();
    for (const w of this.#watches.values()) w.timer?.();
    this.#watches.clear();
  }

  #room(url: string): void {
    const pages = new Set([...this.#watches.values()].map((w) => w.fields.url));
    if (!pages.has(url) && pages.size >= PAGES_MAX) throw new Error(`${PAGES_MAX} pages are watched here already, which is the most`);
  }
  #save(): void { try { this.#o.kept.write(this.#kept); } catch (err) { this.#o.log?.(`what the watched pages said couldn't be kept: ${err instanceof Error ? err.message : String(err)}`); } }

  #next(routine: string, w: Watch): void {
    const k = this.#kept[routine], now = this.#o.now(), every = k?.failing === undefined ? w.fields.everyMs : Math.max(w.fields.everyMs, now - k.failing.since >= UNREAD_MS ? REST_MS : 0);
    const due = w.waiting ? now + POWER_CHECK_MS : k === undefined ? now : Math.max(k.at + (k.second === true && !w.browser && k.failing === undefined ? SECOND_LOOK_MS : every), k.restUntil ?? 0);
    w.timer = this.#o.after(Math.max(0, due - now), () => {
      delete w.timer;
      // One page after another, never all at once.
      this.#turn = this.#turn.then(() => (this.#watches.get(routine) === w ? this.#one(routine, w) : undefined)).catch((err: unknown) => this.#o.log?.(`${routine}: ${err instanceof Error ? err.message : String(err)}`))
        .finally(() => { if (this.#watches.get(routine) === w && !this.#stop.signal.aborted) this.#next(routine, w); });
    });
  }

  /** A rendered response and the site's original text serve different watches on the same address. */
  #render({ url, watch }: PageFields): Promise<Seen | Failure> {
    const key = JSON.stringify([url, watch?.bot]);
    const now = this.#o.now();
    for (const [u, r] of this.#rendered) if (now - r.at >= BROWSER_MS) this.#rendered.delete(u);
    const last = this.#rendered.get(key);
    if (last !== undefined) return last.look;
    if (!this.#o.page) return Promise.resolve({ why: "the built-in browser isn't available on this environment", unavailable: true });
    const entry = { at: now, look: inBrowser(this.#o.page, url, now, watch?.id) };
    this.#rendered.set(key, entry);
    void entry.look.then((l) => {
      entry.at = this.#o.now();
      if ("why" in l && (l.battery || l.unavailable || l.signIn)) this.#rendered.delete(key);
    });
    return entry.look;
  }

  async #look(f: PageFields, had?: Kept, w?: Watch): Promise<Look> {
    if (f.watch || w?.browser) return this.#render(f);
    const plain = await this.#plain(f.url, had);
    if (plain === "same" || "why" in plain || !plain.scripts || this.#stop.signal.aborted) return plain;
    // A real line, even a short one, is enough. An empty shell or a loading message isn't.
    const empty = !plain.lines.length || /^(?:loading[. …]*|(?:please |you need to )?enable javascript\b.*)$/i.test(plain.lines.join(" "));
    if (!empty && (f.part === undefined || partOf(plain.lines, f.part) !== undefined)) return plain;
    const shown = await this.#render(f);
    if ("why" in shown && shown.unavailable) return empty ? { why: "the page has no text before its scripts run, and MOSS reads it without them" } : plain;
    // Losing the words on a plain page is still a change. Only switch if the scripts supply them.
    if (!empty && ("why" in shown ? !shown.battery && !shown.restMs : partOf(shown.lines, f.part!) === undefined)) return plain;
    if (w && (empty || !("why" in shown))) { w.browser = true; w.fields = raised(f); }
    return shown;
  }

  /** Two routines on one page share a look. */
  #plain(url: string, had?: Kept): Promise<Look> {
    const now = this.#o.now(), last = this.#recent.get(url);
    for (const [u, r] of this.#recent) if (now - r.at > SHARED_MS) this.#recent.delete(u);
    if (last !== undefined && now - last.at < (had?.second === true ? SECOND_LOOK_MS / 2 : SHARED_MS)) return last.look;
    // (Only a page watched once is asked whether it changed: "the same" says nothing to a routine that read it at another time.)
    const alone = [...this.#watches.values()].filter((w) => w.fields.url === url).length < 2;
    const asks = alone && (had?.etag !== undefined || had?.modified !== undefined), look = lookAt(this.#o.fetch, url, now, asks ? had : undefined, this.#stop.signal);
    if (asks) return look;
    this.#recent.set(url, { at: now, look });
    void look.then((l) => { if (l !== "same" && "why" in l) this.#recent.delete(url); }, () => this.#recent.delete(url));
    return look;
  }

  async #one(routine: string, w: Watch): Promise<void> {
    const { url, part } = w.fields, had = same(w.fields, this.#kept[routine]) ? this.#kept[routine] : undefined;
    const look = await this.#look(w.fields, had, w);
    if (this.#watches.get(routine) !== w) return;
    w.waiting = look !== "same" && "why" in look && look.battery === true;
    if (w.waiting) return;
    const now = this.#o.now(), head = `The page ${url} `;
    if (look !== "same" && "why" in look) {
      // (One that was never read has nothing to compare with yet: it is tried again like any other.)
      const k: Kept = had ?? { url, ...(w.fields.watch ? { bot: w.fields.watch.bot } : {}), ...(part === undefined ? {} : { part }), text: [], at: now }, failing = k.failing ?? { since: now };
      this.#kept[routine] = { ...k, at: now, failing, ...(w.browser ? { browser: true } : {}), ...(look.restMs === undefined ? {} : { restUntil: now + look.restMs }) };
      this.#save();
      if (failing.told !== true && (look.signIn || now - failing.since >= (look.connection === true ? UNREACHED_MS : UNREAD_MS))) {
        await this.#o.fire(routine, look.signIn ? `${look.why}. MOSS will keep checking.` : `${head}hasn't been readable since ${when(failing.since)}: ${look.why}. MOSS goes on trying every hour.`);
        this.#kept[routine]!.failing = { ...failing, told: true };
        this.#save();
      }
      return;
    }
    if (look === "same") { const { failing: _f, restUntil: _r, second: _s, ...k } = had!; this.#kept[routine] = { ...k, at: now }; this.#save(); return; }
    const next = this.#compare(w.fields, had, look, now);
    // It is told before it is kept: what the bot didn't hear of is still a change at the next look.
    if (next.says !== undefined) {
      try { await this.#o.fire(routine, `${head}changed (looked at ${when(now)}, last read ${when(had!.at)}).\n${next.says}`); }
      catch (err) { this.#kept[routine] = { ...had!, at: now }; this.#save(); throw err; }
    }
    this.#kept[routine] = next.kept;
    this.#save();
  }

  #compare(f: PageFields, had: Kept | undefined, seen: Seen, now: number): { kept: Kept; says?: string } {
    const part = f.part === undefined ? undefined : partOf(seen.lines, f.part);
    const prefix = part?.slice(0, PART_MAX).replace(/[\uD800-\uDBFF]$/, "");
    const kept: Kept = { url: f.url, ...(f.part === undefined ? {} : { part: f.part }), text: f.part === undefined ? seen.lines : prefix ?? null, at: now, ...(seen.etag === undefined ? {} : { etag: seen.etag }), ...(seen.modified === undefined ? {} : { modified: seen.modified }) };
    if (part !== undefined && prefix !== undefined && part.length >= PART_MAX) kept.partOmitted = part.length - prefix.length;
    if (seen.browser) kept.browser = true;
    if (f.watch) kept.bot = f.watch.bot;
    // The first time there is nothing to compare with; nor is there where every look so far failed.
    if (had === undefined || (Array.isArray(had.text) && had.text.length === 0)) return { kept: f.part === undefined && !seen.browser ? { ...kept, second: true } : kept };
    if (f.part !== undefined) {
      const [before, after] = [had.text as string | null, kept.text as string | null];
      if (before === after) return { kept };
      // Older versions spent the last unit on a mark. Compare only what they saved.
      const legacy = had.partOmitted === undefined && before?.length === PART_MAX && before.endsWith("…");
      if (legacy && part !== undefined && part.length > PART_MAX && part.startsWith(before.slice(0, -1))) return { kept };
      const say = (text: string, omitted?: number) => cut(oneLine(text) + (omitted ? ` [${omitted} characters omitted]` : ""));
      const was = before === null ? `the words “${f.part}” weren't on the page`
        : legacy ? say(before.slice(0, -1)) + " [older excerpt]" : say(before, had.partOmitted);
      return { kept, says: `Before: ${was}\nNow: ${after === null ? `the words “${f.part}” are no longer on the page` : say(after, kept.partOmitted)}` };
    }
    const places = placesOf(had.text as string[], seen.lines);
    // What differs a minute after the first look changes by itself.
    if (had.second === true && !seen.browser) return { kept: { ...kept, noise: Object.fromEntries(places.map((p) => [p.after, 3])) } };
    const told = telling(places, had.noise ?? {}), side = (of: "before" | "now") => cut(told.places.flatMap((p) => p[of]).map(oneLine).join("\n")) || "(nothing)";
    return { kept: { ...kept, noise: told.noise }, ...(told.places.length === 0 ? {} : { says: `Gone or different before:\n${side("before")}\nNew or different now:\n${side("now")}` }) };
  }
}

const when = (at: number): string => { const d = new Date(at), two = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };
