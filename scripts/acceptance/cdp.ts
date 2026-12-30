// A small Chrome DevTools protocol client for the UI steps of the acceptance run: it attaches to every page and every
// frame of the headless, offscreen desktop app (out-of-process frames included), records each frame's console messages
// and uncaught errors, and lets a step evaluate, type and click inside any of them. The dev app takes the debugging
// port only behind MOSS_DEV_DEBUG=1 (apps/desktop/src/main/debug-guard.ts); a packaged app never does.
import { scaled } from "./time-scale";


/** The address of the app's main window page. */
export const MAIN_PAGE_URL = "moss-core://app/";
export interface ConsoleEntry { session: string; url: string; level: string; text: string }
export interface FrameInfo { session: string; url: string; type: string; targetId?: string; /** The session this target was attached from: the frame (or page) that holds it. */ parent?: string }

/** What `Cdp.over` needs of a door: `send`, `close`, and `message` events carrying the protocol's JSON text. */
export interface WsLike {
  send(data: string): void;
  close(): void;
  addEventListener(type: "message", fn: (m: { data: unknown }) => void): void;
}

type Pending = { method: string; session?: string; resolve(v: any): void; reject(e: Error): void };

/** What a command to a document that is gone comes to: Chrome's own words when it was gone before the command, ours when it went while the
 *  command was on its way. */
export const FRAME_GONE = /the frame is gone|Session with given id not found/;

/** In-page source of `clippedAway(el, x, y)`: whether the point lies outside the visible box of the page or of any ancestor that clips
 *  (overflow auto, scroll, hidden or clip), as a press there would land on something else or on nothing. */
export const CLIPPED_AWAY_JS = `const clippedAway = (el, x, y) => {
  if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return true;
  for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
    const cs = getComputedStyle(a);
    if (/(auto|scroll|hidden|clip)/.test(cs.overflowX + cs.overflowY)) {
      const ar = a.getBoundingClientRect();
      if (x < ar.left || x > ar.right || y < ar.top || y > ar.bottom) return true;
    }
    // A shown popover is above its containing panes. Use the actual hit, including any overlay.
    if (a.matches(':popover-open')) return !el.contains(document.elementFromPoint(x, y));
  }
  return false;
};`;

/** What a log line may say of an address: its scheme and, when it has one, its host (`moss-sealed://card`), never a path, a query, a fragment or
 *  a `user@`. Any shape that has no host (`about:blank`, `data:…`, `blob:…`, `view-source:…`) prints its scheme alone; anything else prints `?`. */
export function hostOf(url: string): string {
  const m = /^([A-Za-z][A-Za-z0-9+.-]*:)(?:\/\/([^/?#]*))?/s.exec(url);
  if (m === null) return "?";
  const authority = m[2];
  if (authority === undefined) return m[1]!;
  const host = authority.slice(authority.lastIndexOf("@") + 1);
  return `${m[1]}//${host.slice(0, 80)}`;
}

const SIZE_COMMANDS: ReadonlySet<string> = new Set(["Emulation.setDeviceMetricsOverride", "Emulation.clearDeviceMetricsOverride"]);

export class Cdp {
  private seq = 0;
  private readonly pending = new Map<number, Pending>();
  readonly console: ConsoleEntry[] = [];
  readonly frames = new Map<string, FrameInfo>();
  private readonly waiters: (() => void)[] = [];
  /** Every protocol event, for a probe that answers `Fetch.requestPaused` and the like. */
  readonly listeners: ((m: { method: string; params: any; sessionId?: string }) => void)[] = [];

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener("message", (m) => this.onMessage(JSON.parse(String(m.data))));
  }

  static async connect(port: number): Promise<Cdp> {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`);
    const { webSocketDebuggerUrl } = (await res.json()) as { webSocketDebuggerUrl: string };
    const ws = new WebSocket(webSocketDebuggerUrl);
    await new Promise<void>((ok, bad) => { ws.addEventListener("open", () => ok()); ws.addEventListener("error", () => bad(new Error("devtools socket"))); });
    const cdp = new Cdp(ws);
    await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    await cdp.send("Target.setDiscoverTargets", { discover: true });
    return cdp;
  }

  /** A client over a door that is shaped like a WebSocket (it sends a line of text and hands back messages): the preview's control door,
   *  which relays the same protocol to the app's own window. The caller names the page's session itself (it is not discovered). */
  static over(ws: WsLike): Cdp { return new Cdp(ws as unknown as WebSocket); }

  close(): void { try { this.ws.close(); } catch { /* gone */ } }

  /** How long a command waits for its answer. */
  answerMs = scaled(20_000);

  /** Windows only. The acceptance run's MOSS Code window is never shown (a headless run shows none), and on a Windows runner (no graphics
   *  card) such a window makes a compositor frame for a capture only every other time: a `Page.captureScreenshot` sent after an idle moment
   *  waits, and is answered when the next request arrives or the page does something (run 49794636797: 8 of 8 stalls; the same window
   *  shown at opacity 0 answered 12 of 12 captures in under 100 ms, run 49799022557, so a person's shown window does not stall). While a
   *  capture is pending a small capture is sent every `nudgeEveryMs` to ask the window for a frame; the real capture keeps its own
   *  `answerMs`, so a window that never makes a frame still fails the row. */
  nudgeCaptures = process.platform === "win32";
  nudgeEveryMs = 1_500;
  /** Captures made through `send`, and how many of them needed at least one nudge. */
  captures = 0;
  nudged = 0;

  /** The small extra captures under way, by document. A capture that starts while a size is set (`Emulation.setDeviceMetricsOverride`)
   *  gives the window its own size and, when it ends, sets that size again, also after it was taken away (Chromium's page_handler.cc). MOSS
   *  Code's window was at the pictures' 1180x760 at 2 again after it had its own size (run 51851008390), so no size is set or taken away
   *  before the extra captures have ended. */
  private readonly extra = new Map<string | undefined, Set<Promise<unknown>>>();

  send<T = any>(method: string, params: object = {}, session?: string): Promise<T> {
    if (SIZE_COMMANDS.has(method) && (this.extra.get(session)?.size ?? 0) > 0) return this.extraEnded(session, method).then(() => this.sendNow<T>(method, params, session));
    const real = this.sendNow<T>(method, params, session);
    if (method === "Page.captureScreenshot") {
      this.captures++;
      if (this.nudgeCaptures) this.nudgeWhilePending(real, session);
    }
    return real;
  }

  private nudgeWhilePending(real: Promise<unknown>, session: string | undefined): void {
    let counted = false;
    const timer = setInterval(() => {
      if (!counted) { counted = true; this.nudged++; }
      this.extraCapture(session);
    }, this.nudgeEveryMs);
    const stop = (): void => clearInterval(timer);
    real.then(stop, stop);
  }

  private extraCapture(session: string | undefined): void {
    const under = this.extra.get(session) ?? new Set<Promise<unknown>>();
    this.extra.set(session, under);
    const one: Promise<unknown> = this.sendNow("Page.captureScreenshot", { format: "png" }, session).catch(() => undefined).then(() => under.delete(one));
    under.add(one);
  }

  /** The extra captures ended: one the window leaves waiting is answered as the real one is, by asking for another. */
  private async extraEnded(session: string | undefined, before: string): Promise<void> {
    const from = Date.now(), under = this.extra.get(session)!, left = under.size;
    while (under.size > 0 && Date.now() - from < this.answerMs) {
      const ended = await Promise.race([Promise.all([...under]).then(() => true), new Promise<false>((r) => setTimeout(() => r(false), this.nudgeEveryMs))]);
      if (!ended) this.extraCapture(session);
    }
    console.error(`acceptance: ${left} extra capture(s) still under way before ${before}; ${under.size === 0 ? "ended" : `${under.size} not ended`} after ${Date.now() - from} ms`);
  }

  private sendNow<T = any>(method: string, params: object, session: string | undefined): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { method, ...(session !== undefined ? { session } : {}), resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, ...(session !== undefined ? { sessionId: session } : {}) }));
      setTimeout(() => { if (this.pending.delete(id)) reject(new Error(`${method}: no answer`)); }, this.answerMs);
    });
  }

  private onMessage(m: any): void {
    if (typeof m.id === "number") {
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      if (m.error) p?.reject(new Error(`${m.error.message}${p.method === "" ? "" : ` (${p.method})`}`)); else p?.resolve(m.result);
      return;
    }
    for (const l of this.listeners) { try { l(m); } catch { /* a probe's own */ } }
    const s: string = m.sessionId ?? "browser";
    if (m.method === "Target.attachedToTarget") {
      const sid: string = m.params.sessionId;
      const info = m.params.targetInfo as { url: string; type: string; targetId?: string };
      this.frames.set(sid, { session: sid, url: info.url, type: info.type, ...(info.targetId !== undefined ? { targetId: info.targetId } : {}), ...(typeof m.sessionId === "string" ? { parent: m.sessionId } : {}) });
      void this.arm(sid);
    } else if (m.method === "Target.detachedFromTarget") {
      this.gone(m.params.sessionId as string);
    } else if (m.method === "Target.targetInfoChanged") {
      // A target attached before its page loaded (a surface window: the island, the pill) was named by its first
      // address, about:blank: its own address once it has one (the island press found no island target without it).
      const info = m.params.targetInfo as { url: string; type: string; targetId: string };
      for (const f of this.frames.values()) if (f.targetId === info.targetId) { f.url = info.url; f.type = info.type; }
    } else if (m.method === "Runtime.consoleAPICalled") {
      const text = (m.params.args as { value?: unknown; description?: string }[]).map((a) => (a.value !== undefined ? String(a.value) : a.description ?? "")).join(" ");
      this.console.push({ session: s, url: this.frames.get(s)?.url ?? "", level: m.params.type, text });
    } else if (m.method === "Runtime.exceptionThrown") {
      const d = m.params.exceptionDetails as { text: string; exception?: { description?: string }; url?: string; lineNumber?: number; columnNumber?: number };
      this.console.push({ session: s, url: this.frames.get(s)?.url ?? "", level: "exception", text: `${d.exception?.description ?? d.text} @ ${d.url ?? ""}:${d.lineNumber ?? "?"}:${d.columnNumber ?? "?"}` });
    } else if (m.method === "Log.entryAdded") {
      const e = m.params.entry as { level: string; text: string; url?: string };
      this.console.push({ session: s, url: this.frames.get(s)?.url ?? "", level: `log.${e.level}`, text: `${e.text} ${e.url ?? ""}` });
    }
    for (const w of this.waiters.splice(0)) w();
  }

  /** A document went away (its frame was taken out, its window closed). Chrome answers no command that was on its way to it, nor to one inside it:
   *  they end here at once. Left to wait, one look that met a window loading again used up the whole time of the step that would have looked
   *  again (run 51567630630, window-3's microphone row: the look 60 s, the row 60 s, and the window long since there). */
  private gone(sid: string): void {
    const within = (session: string | undefined): boolean => {
      for (let cur = session, n = 0; cur !== undefined && n < 16; cur = this.frames.get(cur)?.parent, n++) if (cur === sid) return true;
      return false;
    };
    for (const [id, p] of [...this.pending]) if (within(p.session)) { this.pending.delete(id); p.reject(new Error(`${p.method}: the frame is gone`)); }
  }

  private async arm(sid: string): Promise<void> {
    const t = (method: string, params: object = {}) => this.send(method, params, sid).catch(() => undefined);
    await t("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    await t("Runtime.enable");
    await t("Log.enable");
    await t("Page.enable");
    await t("Runtime.runIfWaitingForDebugger");
  }

  /** The addresses of the frames that hold a session's document, the nearest first, up to the page: where in which window it is drawn. */
  async ancestry(session: string): Promise<string[]> {
    const out: string[] = [];
    for (let cur = this.frames.get(session)?.parent, n = 0; cur !== undefined && n < 8; cur = this.frames.get(cur)?.parent, n++) out.push(await this.urlOf(cur));
    return out;
  }

  /** The URL a session's document has now. */
  async urlOf(session: string): Promise<string> {
    const r = await this.send<{ result: { value?: string } }>("Runtime.evaluate", { expression: "location.href", returnByValue: true }, session).catch(() => undefined);
    return r?.result.value ?? this.frames.get(session)?.url ?? "";
  }

  /** Evaluates in a session; the value, or the thrown message. */
  async evaluate(session: string, expression: string): Promise<unknown> {
    const r = await this.send<{ result: { value?: unknown; description?: string }; exceptionDetails?: { exception?: { description?: string }; text: string } }>(
      "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, session);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }

  /** How long `documents()` waits for one frame to answer before it goes on without it (a seam for the stand-in test). */
  frameAnswerMs = scaled(8_000);

  /** The frames the LAST `documents()` left out because they did not answer in time (the frame's address as the target list has it: for a check
   *  here, never printed). A frame that is silent is not known to be gone: a check that something is NOT drawn must not pass over one (`absent`). */
  silent: { session: string; type: string; url: string }[] = [];

  /** Every attached document: its session, URL now, and title. The frames are asked all at once and each is given `frameAnswerMs`: a page that
   *  cannot answer (a throttled or still-loading window) used to hold the whole listing for a command's full wait (60 s on a runner), so the page
   *  that was drawn and ready was not seen in time (step 61, runs 46809233808 and 46836715443). A frame that did not answer is named (its kind and
   *  address up to the host: never a token) and left out of the listing, and kept in `silent`. A window's document that loads again is drawn unseen
   *  beside the old one until it is whole (the core root's `data-moss-pending`): it, and what is framed in it, isn't listed before it is the window. */
  async documents(): Promise<{ session: string; url: string; text: string }[]> {
    const asked = [...this.frames.values()].filter((f) => f.type === "page" || f.type === "iframe" || f.type === "webview");
    const silent: { session: string; type: string; url: string }[] = [];
    const unseen = new Set<string>();
    const answers = await Promise.all(asked.map(async (f) => {
      const slow = Symbol("slow");
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const v = await Promise.race([
          this.evaluate(f.session, "JSON.stringify({u:location.href,t:(document.body&&document.body.innerText||'').slice(0,400),n:[...document.querySelectorAll('iframe[data-moss-pending]')].map((f)=>f.src)})"),
          new Promise<typeof slow>((r) => { timer = setTimeout(() => r(slow), this.frameAnswerMs); }),
        ]);
        if (v === slow) {
          silent.push({ session: f.session, type: f.type, url: f.url });
          console.error(`cdp: a ${f.type} (${hostOf(f.url)}) did not answer in ${Math.round(this.frameAnswerMs / 1000)} s; the listing goes on without it`);
          return undefined;
        }
        const o = JSON.parse(v as string) as { u: string; t: string; n?: string[] };
        for (const url of o.n ?? []) unseen.add(url);
        return { session: f.session, url: o.u, text: o.t };
      } catch { return undefined; /* a frame that is gone */ } finally { if (timer !== undefined) clearTimeout(timer); }
    }));
    this.silent = silent;
    const drawn = answers.filter((x): x is { session: string; url: string; text: string } => x !== undefined);
    if (unseen.size === 0) return drawn;
    const off = new Set(drawn.filter((d) => unseen.has(d.url)).map((d) => d.session));
    const within = (session: string): boolean => { for (let cur: string | undefined = session, n = 0; cur !== undefined && n < 16; cur = this.frames.get(cur)?.parent, n++) if (off.has(cur)) return true; return false; };
    return drawn.filter((d) => !within(d.session));
  }

  /** Whether NO document whose address `match` takes is drawn: none listed, and none silent in the last listing (a frame that did not answer may
   *  well be the one looked for, so it is not "gone": the check says no, and a caller that polls looks again). */
  async absent(match: (url: string) => boolean): Promise<boolean> {
    const listed = await this.documents();
    return !listed.some((d) => match(d.url)) && !this.silent.some((f) => match(f.url));
  }

  /** Waits until `probe` is truthy for some document, polling; the document that satisfied it. */
  async waitFor(what: string, timeoutMs: number, probe: (d: { session: string; url: string; text: string }) => boolean): Promise<{ session: string; url: string; text: string }> {
    const long = scaled(timeoutMs);
    const end = Date.now() + long;
    for (;;) {
      for (const d of await this.documents()) if (probe(d)) return d;
      if (Date.now() > end) throw new Error(`${what}: not within ${Math.round(long / 1000)} s`);
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  /** A trusted click at a point of a session's viewport (CSS pixels). */
  async click(session: string, x: number, y: number): Promise<void> {
    // A press outside the window lands on nothing: it is refused here, loudly, so a target that was not on screen is caught at once.
    const size = (await this.evaluate(session, "[window.innerWidth, window.innerHeight]").catch(() => undefined)) as [number, number] | undefined;
    if (size !== undefined && (x < 0 || y < 0 || x > size[0] || y > size[1])) throw new Error(`the target is not on screen (a press at ${Math.round(x)},${Math.round(y)} in a ${size[0]}x${size[1]} window)`);
    // A window under load (a shard at a high load average) can leave one of the three events unanswered for 20 s: the press is
    // made again, twice at most, only for that answer's absence.
    for (let attempt = 0; ; attempt++) {
      let pressed = false;
      try {
        for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
          await this.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, buttons: type === "mousePressed" ? 1 : 0 }, session);
          pressed = type === "mousePressed";
        }
        return;
      } catch (err) {
        // A card's sealed button answers as the mouse goes down, and an answered card goes, its frame with it: letting go then meets nothing, as a
        // person's does (run 51674300948, window-3). Whether the answer was taken is for the row to see. Any other page's button needs the letting go.
        if (pressed && this.frames.get(session)?.url.startsWith("moss-sealed://") === true && FRAME_GONE.test(String((err as Error).message))) return;
        if (attempt >= 2 || !/no answer/.test(String((err as Error).message))) throw err;
      }
    }
  }

  /** The centre of the first element matching `selector` (or whose text contains `text`) in a session, in that session's viewport
   *  (scrolled into view first when it lies outside it). */
  /** `text` is matched as a substring of the element's text; written `=Name` it must be one whole line of it, or its aria-label. */
  async centerOf(session: string, selector: string, text?: string): Promise<{ x: number; y: number } | undefined> {
    const v = await this.evaluate(session, `(() => {
      ${CLIPPED_AWAY_JS}
      const els = [...document.querySelectorAll(${JSON.stringify(selector)})].filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; });
      const el = ${text === undefined ? "els[0]" : `els.find((e) => ${text.startsWith("=") ? `(e.innerText || '').split('\\n').some((l) => l.trim() === ${JSON.stringify(text.slice(1))}) || e.getAttribute('aria-label') === ${JSON.stringify(text.slice(1))}` : `(e.innerText || e.getAttribute('aria-label') || '').includes(${JSON.stringify(text)})`})`};
      if (!el) return null;
      let r = el.getBoundingClientRect();
      // Below the fold (a long list: the Installed tab on a home with many plugins), a press at its place would land
      // outside the view and do nothing: it is scrolled into view first, as a person does.
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      // The same when something else is at the point: a button just inside the bottom edge has a classic scroll bar (a runner has no pointing
      // device, so its bars are always drawn) over its centre, and a press there lands on the bar and does nothing.
      const there = document.elementFromPoint(Math.min(Math.max(cx, 0), window.innerWidth - 1), Math.min(Math.max(cy, 0), window.innerHeight - 1));
      const covered = there === null || !(there === el || el.contains(there) || there.contains(el));
      // elementFromPoint looks through a scroll bar (it names the button under it), so the bars are read directly: the point must lie in
      // the area without bars (the client box) of the page and of every scrolling ancestor; a button at the end of a long pane sits there
      // until it is scrolled to the middle (or as far as the pane goes, which clears the bar).
      const de = document.documentElement;
      let underBar = cx > de.clientWidth || cy > de.clientHeight;
      for (let a = el.parentElement; a && a !== document.body && a !== de && !underBar; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (!/(auto|scroll)/.test(cs.overflowX + cs.overflowY)) continue;
        const ar = a.getBoundingClientRect();
        if (cx > ar.left + a.clientLeft + a.clientWidth || cy > ar.top + a.clientTop + a.clientHeight) underBar = true;
      }
      // (A middle in the last pixel is as good as outside: the page finds nothing at 719.6 of 720.)
      if (cx < 0 || cy < 0 || cx > window.innerWidth - 1 || cy > window.innerHeight - 1 || covered || underBar) {
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        r = el.getBoundingClientRect();
      }
      // Still clipped by a pane it sits in (it doesn't scroll to the target): not a place a press can land.
      if (clippedAway(el, r.left + r.width / 2, r.top + r.height / 2)) return null;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`);
    // Still outside the window after the scroll (its pane doesn't scroll to it): not a place a press can land, so not an answer.
    const at = v as { x: number; y: number } | null | undefined;
    if (at === null || at === undefined) return undefined;
    const size = (await this.evaluate(session, "[window.innerWidth, window.innerHeight]").catch(() => undefined)) as [number, number] | undefined;
    if (size !== undefined && (at.x < 0 || at.y < 0 || at.x > size[0] || at.y > size[1])) return undefined;
    return at;
  }

  /** The centre of a code session's row in the window's sidebar, ready to press: the row's project group unfolded when it is folded,
   *  and the row scrolled into the list's view (one helper for every row that presses a session row; `id` undefined: the first one).
   *  `id` is the session's id, matched on the row's `data-session` (what never changes as its title lands), or a text the row
   *  shows. Undefined when this document has no such row. */
  async sessionRowCenter(session: string, id?: string): Promise<{ x: number; y: number } | undefined> {
    const v = await this.evaluate(session, `(() => {
      const id = ${JSON.stringify(id ?? null)};
      const rows = () => [...document.querySelectorAll(".cl-sidebar .cl-sidebar__agent .cl-sidebar__row")].filter((e) => id === null || e.getAttribute("data-session") === id || (e.textContent || "").includes(id));
      if (rows().length === 0 && document.querySelector(".cl-sidebar")) {
        // A folded project group hides its rows: a person opens it (the toggle), and the row is there.
        for (const t of document.querySelectorAll(".cl-sidebar__project-toggle[aria-expanded=false]")) t.click();
      }
      return null;
    })()`).catch(() => undefined);
    void v;
    await new Promise((r) => setTimeout(r, 150));
    // The first row (or the one named) that a press would reach: scrolled into the list's view, with the row itself (or what it holds)
    // under its centre. A row something else sits over (the list's own header, a sheet) is passed over, as a person presses the next one.
    const at = (await this.evaluate(session, `(() => {
      ${CLIPPED_AWAY_JS}
      const id = ${JSON.stringify(id ?? null)};
      const rows = [...document.querySelectorAll(".cl-sidebar .cl-sidebar__agent .cl-sidebar__row")].filter((e) => (id === null || e.getAttribute("data-session") === id || (e.textContent || "").includes(id)) && e.getBoundingClientRect().width > 0);
      for (const el of rows) {
        el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        if (clippedAway(el, x, y)) continue;
        const hit = document.elementFromPoint(x, y);
        if (hit !== null && (el === hit || el.contains(hit))) return { x, y };
      }
      return null;
    })()`).catch(() => undefined)) as { x: number; y: number } | null | undefined;
    return at ?? undefined;
  }

  /** The sessions of the frames there are and were (one that is gone answers so at once). */
  frameSessions(): string[] { return [...this.frames.values()].filter((f) => f.type === "iframe").map((f) => f.session); }

  /** The main window's own page (its top-level target), or undefined while it has none. */
  mainPage(): string | undefined {
    return [...this.frames.values()].find((f) => f.type === "page" && f.url === MAIN_PAGE_URL)?.session;
  }

  /** The main window's own page by what the pages say of themselves: its address can have changed before its changes were listened to. */
  async mainPageNow(): Promise<string | undefined> {
    const known = this.mainPage();
    if (known !== undefined) return known;
    const tops = [...this.frames.values()].filter((f) => f.type === "page" && f.parent === undefined);
    const said = await Promise.all(tops.map((f) => Promise.race([this.urlOf(f.session), new Promise<string>((r) => setTimeout(() => r(""), this.frameAnswerMs))])));
    const main = tops[said.indexOf(MAIN_PAGE_URL)];
    if (main !== undefined) main.url = MAIN_PAGE_URL;
    return main?.session;
  }

  /** The main window's pixels (a top-level target only: a frame's session can't capture). */
  async screenshot(): Promise<Buffer> {
    const main = await this.mainPageNow();
    if (main === undefined) throw new Error(`no main window target; attached: ${[...this.frames.values()].map((f) => `${f.type} ${hostOf(f.url)}`).join(", ").slice(0, 400) || "nothing"}`);
    const r = await this.send<{ data: string }>("Page.captureScreenshot", { format: "png" }, main);
    return Buffer.from(r.data, "base64");
  }
}
