import type { Cdp } from "../acceptance/cdp";
import { millis, report, time } from "./meter";
import { LAST, NEEDLE, OTHER } from "./seed";

const j = JSON.stringify;
export async function until<T>(label: string, probe: () => Promise<T | undefined>, delay = 50): Promise<T> {
  const end = Date.now() + 90_000;
  do {
    const value = await probe();
    if (value !== undefined) return value;
    await Bun.sleep(delay);
  } while (Date.now() < end);
  throw new Error("not seen: " + label);
}

/** Wait in the document itself, through a paint after the requested content is laid out.
 *  Start the clock only after locating the target. Include the input round trip. */
export class Window {
  private constructor(readonly cdp: Cdp, readonly page: string, readonly name: "code" | "moss") {}

  static async ready(cdp: Cdp, name: "code" | "moss", setup = false) {
    const selector = name === "code" ? ".cl-sidebar__action" : "[data-bot-row]";
    return until(name + " ready", async () => {
      for (const d of await cdp.documents()) {
        const skip = setup && await cdp.centerOf(d.session, "[data-moss-welcome=skip]").catch(() => undefined);
        if (skip) { await cdp.click(d.session, skip.x, skip.y); return; }
        if (await cdp.centerOf(d.session, selector).catch(() => undefined)) {
          const w = new Window(cdp, d.session, name);
          await w.paint(`document.querySelector(${j(selector)})?.getBoundingClientRect().width > 0`);
          return w;
        }
      }
      return undefined;
    });
  }

  private read<T>(expr: string) { return this.cdp.evaluate(this.page, expr) as Promise<T>; }

  async paint(ready: string) {
    try { await this.frames(ready); } catch (err) {
      // What stood there instead: without it a failure on a runner says only that the wanted thing was missing.
      if (err instanceof Error && err.message.includes("not painted: ")) err.message += "\n" + await this.instead();
      throw err;
    }
  }

  /** The page as it stands, in names of parts and states only (never a text of the page, never an address with its token). */
  private async instead(): Promise<string> {
    const here = await this.read<object>(`(() => {
      const all = (s) => [...document.querySelectorAll(s)], field = document.querySelector(".cv-start__field"), old = document.querySelector(".cl-new-session");
      return {
        pages: all("[data-moss-spot=main]").map((e) => ({ page: e.dataset.mossKey, parts: e.children.length, ...(e.dataset.mossPending !== undefined ? { unanswered: true } : {}), ...(e.dataset.mossEmpty ? { empty: e.dataset.mossEmpty } : {}) })),
        current: all(".cl-sidebar__action").filter((e) => e.getAttribute("aria-current") === "page").map((e) => all(".cl-sidebar__action").indexOf(e)),
        field: field === null ? "none" : { disabled: field.disabled, width: field.clientWidth, refusal: document.querySelector(".cv-start [role=alert]") !== null },
        ...(old !== null ? { shellsOwnPage: true } : {}),
        unanswered: all("[data-moss-pending]").map((e) => e.dataset.mossSpot + ":" + (e.dataset.mossKey ?? "")),
        stopped: all(".moss-part-missing, [data-start-stopped]").length, inert: document.body.inert, focused: document.hasFocus(),
      };
    })()`).catch(() => "the page didn't answer");
    const top = this.cdp.mainPage();
    const over = top === undefined ? "no window" : await this.cdp.evaluate(top, `(() => {
      const page = document.querySelector("#moss-page");
      return {
        guide: page && !page.hidden ? document.querySelector("[data-moss-welcome-step]")?.dataset.mossWelcomeStep ?? "another page" : "none",
        frames: [...document.querySelectorAll("#moss-stage > iframe")].map((f) => ({ loading: f.dataset.mossPending !== undefined, inert: f.inert })),
      };
    })()`).catch(() => "the window didn't answer");
    return "instead: " + j({ here, over });
  }

  private async frames(ready: string) {
    await this.read(`new Promise((resolve, reject) => {
      const end = performance.now() + 30000;
      function frame() {
        if (${ready}) requestAnimationFrame(() => resolve(true));
        else if (performance.now() > end) reject(new Error("not painted: " + ${j(ready)}));
        else requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    })`);
  }

  async press(selector: string, text?: string) {
    const at = await until(selector + (text ?? ""), () => this.cdp.centerOf(this.page, selector, text));
    const since = performance.now();
    await this.cdp.click(this.page, at.x, at.y);
    return since;
  }

  private async key(text: string) {
    await this.cdp.send("Input.dispatchKeyEvent", { type: "char", key: text, text }, this.page);
  }

  private get viewport() { return this.name === "code" ? ".cl-conv__viewport" : ".messages"; }
  private get field() { return this.name === "code" ? ".cl-composer__field" : ".composer textarea"; }

  async open(id: string, label: string, text: string) {
    const code = this.name === "code";
    const row = code ? `.cl-sidebar__row[data-session="${id}"]` : `[data-bot-row="${id}"]`;
    if (code) await this.cdp.sessionRowCenter(this.page, id);
    const trace = !code && !!process.env.MEASURE_PAIR;
    if (trace) await this.read(`(() => {
      const marks = {}, once = { capture: true, once: true };
      for (const name of ["ask", "reply"]) performance.clearMarks("moss-open-" + name);
      document.addEventListener("pointerdown", e => { marks.down = e.timeStamp; }, once);
      document.addEventListener("click", e => { marks.click = e.timeStamp; }, once);
      const observer = new MutationObserver(() => {
        if (marks.click === undefined || !document.querySelector(".messages")?.textContent.includes(${j(text)})) return;
        marks.rows = performance.now();
        observer.disconnect();
        requestAnimationFrame(() => {
          marks.frame = performance.now();
          requestAnimationFrame(() => { marks.paint = performance.now(); });
        });
      });
      observer.observe(document, { subtree: true, childList: true, characterData: true });
      window.mossReading = started => {
        observer.disconnect();
        delete window.mossReading;
        for (const name of ["ask", "reply"]) {
          const at = performance.getEntriesByName("moss-open-" + name, "mark").find(m => m.startTime >= marks.down);
          if (at) marks[name] = at.startTime;
        }
        return { opaque: document.documentElement.hasAttribute("data-opaque"), toDown: Math.round(performance.timeOrigin + marks.down - started),
          ...Object.fromEntries(Object.entries(marks).map(([k, at]) => [k, Math.round(at - marks.down)])) };
      };
    })()`);
    const since = await this.press(row);
    const dispatch = millis(since), started = Date.now() - dispatch;
    try {
      await this.paint(`[...document.querySelectorAll(${j(this.viewport)})].some(e => e.clientWidth && e.innerText.includes(${j(text)})) && document.querySelector(${j(this.field)})?.clientWidth`);
      report(this.name + "_" + label + "_ms", millis(since));
    } finally {
      if (trace) report("moss_" + label + "_phases", { dispatch, ...await this.read<object>("window.mossReading(" + started + ")") });
    }
  }

  async conversation(long: string, other: string) {
    await this.open(long, "open", LAST);
    await this.open(other, "switch_away", OTHER);
    await this.open(long, "switch_back", LAST);
    await Bun.sleep(500);
    const view = `document.querySelector(${j(this.viewport)})`;
    const at = await until("messages", () => this.cdp.centerOf(this.page, this.viewport));
    const samples: number[] = [];
    for (let i = 0; i < 6; i++) {
      const was = await this.read<number>(view + ".scrollTop");
      if (was < 1) throw new Error("no older messages to scroll to");
      const since = performance.now();
      await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: at.x, y: at.y, deltaX: 0, deltaY: -450 }, this.page);
      await this.paint(`${view}.scrollTop !== ${was}`);
      samples.push(millis(since));
    }
    report(this.name + "_wheel_ms", samples);
  }

  async changes() {
    const since = await this.press("button.cl-panel-toggle[aria-label=Changes]");
    await this.paint(`document.querySelector('.cl-diff-file[data-path="part-0/page-0.txt"]')?.clientWidth`);
    report("code_changes_ms", millis(since));
    await this.press("button.cl-panel-toggle[aria-label=Changes][aria-pressed=true], button.cl-panel-toggle[aria-label=Panel][aria-pressed=true]");
  }

  async search() {
    await this.press(".cl-sidebar__action", "Search");
    await this.paint("document.querySelector('.cl-search__field') === document.activeElement");
    await time("code_search", async () => {
      const start = performance.now();
      for (const c of NEEDLE) await this.key(c);
      const typed = performance.now();
      await this.paint(`document.querySelector('.cl-search__said')?.innerText.includes(${j(NEEDLE)})`);
      report("search_phases", { typingMs: Math.round(typed - start), finalKeyToHitMs: millis(typed) });
    });
    for (const type of ["keyDown", "keyUp"]) await this.cdp.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, this.page);
  }

  async library() {
    // Keep the full press-to-paint measure below. Also time the actual trusted input
    // inside the document to distinguish two IPC trips from mounting and drawing.
    await this.read(`(() => {
      const marks = {}, once = { once: true, capture: true };
      document.addEventListener("pointerdown", e => { marks.down = e.timeStamp; }, once);
      document.addEventListener("click", e => { marks.click = e.timeStamp; }, once);
      const observe = new MutationObserver(() => {
        if (marks.click === undefined) return;
        if (!marks.route && document.querySelector('[data-moss-spot="main"][data-moss-key="library"]')) marks.route = performance.now();
        if (!marks.page && document.querySelector('.cl-library:not([data-made])')) marks.page = performance.now();
        if (marks.page && document.querySelector('.cl-library__file')?.title.startsWith('review-')) {
          marks.file = performance.now();
          observe.disconnect();
          requestAnimationFrame(() => requestAnimationFrame(() => { marks.paint = performance.now(); }));
        }
      });
      observe.observe(document, { subtree: true, childList: true });
      window.libraryReading = () => {
        observe.disconnect();
        delete window.libraryReading;
        return Object.fromEntries(Object.entries(marks).map(([k, at]) => [k, Math.round(at - marks.down)]));
      };
    })()`);
    const since = await this.press(".cl-sidebar__action", "Library");
    const pressed = performance.now();
    await this.paint("document.querySelector('.cl-library__file')?.title.startsWith('review-')");
    const elapsed = millis(since);
    report("code_library_ms", elapsed);
    report("library_phases", { pressMs: Math.round(pressed - since), afterPressMs: millis(pressed) });
    report("library_from_pointer_ms", await this.read("window.libraryReading()"));
    return elapsed;
  }

  async front() {
    await this.cdp.send("Page.bringToFront", {}, this.name === "code" ? this.cdp.mainPage() : this.page);
  }

  async type() {
    await this.front();
    await this.press(this.field);
    const samples: number[] = [];
    let typed = "";
    for (const c of "Add the notes here") {
      const since = performance.now();
      await this.key(c);
      typed += c;
      await this.paint(`document.querySelector(${j(this.field)})?.value === ${j(typed)}`);
      samples.push(millis(since));
      await Bun.sleep(50);
    }
    report(this.name + "_typing_ms", samples);
  }
}
