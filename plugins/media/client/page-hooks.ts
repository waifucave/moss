// What Motion's editor does that a plugin's panel frame must answer itself, installed once per document before the editor starts:
//  - its workers, its audio worklet and its relative fetches name files by a URL relative to the page, which resolves against the plugin's
//    own address, not the download's: each is moved to the download's base;
//  - a render is handed over as an `<a download>` click on a blob URL: the click is swallowed (nothing is ever downloaded by the
//    browser), and the bytes go to the caller that asked for a file of that name (`expect`), else to `unasked` (what the person exported
//    in the editor itself), which only keeps them for a Save as…;
//  - its own file pickers (`showOpenFilePicker` and the like, and an `<input type=file>` it clicks) are refused: files come and go
//    through the panel's Open… and Save, which use MOSS's files.
// Every seam takes the window, so a test can give a stand-in.

export interface CaughtDownload { name: string; bytes: Uint8Array }

interface Waiter { match: (name: string) => boolean; take: (d: CaughtDownload) => void }

/** A wait for a download whose name `match` accepts; `cancel` ends it (a download that arrives after it is dropped). */
export interface Expectation { got: Promise<CaughtDownload>; cancel(): void }

type Win = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const isRelative = (s: string): boolean => !/^[a-z][a-z0-9+.-]*:/i.test(s) && !s.startsWith("/");

export class PageHooks {
  #base = "";
  #installed = new WeakSet<object>();
  readonly #waiters = new Set<Waiter>();
  /** Takes a download nobody was waiting for. */
  unasked?: (d: CaughtDownload) => void;
  /** The names (and sizes) of the downloads swallowed, newest last: evidence for a status line, never contents. */
  readonly seen: { name: string; size: number }[] = [];
  /** How many times the editor asked for a file picker. */
  pickers = 0;
  /** How many URLs were moved to the download's base. */
  moved = 0;

  /** Installs the hooks on `w` once (a second call only updates the base the URLs are moved to). */
  install(base: string, w: Win = globalThis as Win): void {
    const href = typeof w.location === "undefined" ? "http://localhost/" : String(w.location.href);
    this.#base = new URL(base.endsWith("/") ? base : `${base}/`, href).href;
    if (this.#installed.has(w)) return;
    this.#installed.add(w);
    const self = this;

    // A URL the editor already resolved against the document (`new URL("worker.js", location.href)`): a file in the document's own top folder.
    const sameDoc = (s: string): string | undefined => {
      try {
        const u = new URL(s, href);
        if (u.protocol === new URL(href).protocol && u.host === new URL(href).host && !u.pathname.startsWith("/_x/") && u.pathname.split("/").length === 2) return new URL(u.pathname.slice(1) + u.search, self.#base).href;
      } catch {
        // not a URL
      }
      return undefined;
    };
    const moved = (s: string): string | undefined => (isRelative(s) ? new URL(s, self.#base).href : sameDoc(s));

    if (typeof w.Worker === "function") {
      w.Worker = new Proxy(w.Worker, {
        construct(target: any, args: any[], newTarget: any): object { // eslint-disable-line @typescript-eslint/no-explicit-any
          let a = args;
          if (typeof args[0] === "string" || args[0] instanceof URL) {
            const to = moved(String(args[0]));
            if (to !== undefined) {
              a = [to, ...args.slice(1)];
              self.moved++;
            }
          }
          return Reflect.construct(target, a, newTarget);
        },
      });
    }
    const worklet = w.AudioWorklet?.prototype;
    if (worklet !== undefined && typeof worklet.addModule === "function") {
      const orig = worklet.addModule;
      worklet.addModule = function (this: unknown, url: string | URL, options?: unknown): Promise<void> {
        const to = moved(String(url));
        if (to !== undefined) self.moved++;
        return orig.call(this, to ?? url, options);
      };
    }
    if (typeof w.fetch === "function") {
      const orig = w.fetch;
      w.fetch = function (this: unknown, input: unknown, init?: unknown): Promise<Response> {
        let arg = input;
        if (typeof input === "string" && isRelative(input)) {
          arg = new URL(input, self.#base).href;
          self.moved++;
        }
        return orig.call(w, arg, init);
      };
    }

    // A render, handed over as a download of a blob.
    const urls = new Map<string, Blob>();
    const URLC = w.URL as typeof URL | undefined;
    if (URLC !== undefined && typeof URLC.createObjectURL === "function") {
      const create = URLC.createObjectURL.bind(URLC);
      URLC.createObjectURL = (obj: Blob | MediaSource): string => {
        const u = create(obj);
        if (obj instanceof Blob) {
          urls.set(u, obj);
          // A blob nobody clicked is not kept for ever.
          if (urls.size > 64) urls.delete(urls.keys().next().value as string);
        }
        return u;
      };
    }
    const Anchor = w.HTMLAnchorElement?.prototype;
    if (Anchor !== undefined && typeof Anchor.click === "function") {
      const orig = Anchor.click;
      Anchor.click = function (this: HTMLAnchorElement): void {
        if (!this.hasAttribute("download")) return void orig.call(this);
        const name = this.getAttribute("download") ?? "";
        const blob = urls.get(this.href);
        urls.delete(this.href);
        if (blob !== undefined) void self.#offer(name, blob);
        // A download never reaches the browser, whatever it was (the swallowed ones only count).
        else self.seen.push({ name, size: -1 });
      };
    }

    // The editor's own file pickers: refused.
    for (const n of ["showOpenFilePicker", "showSaveFilePicker", "showDirectoryPicker"]) {
      if (typeof w[n] === "function") w[n] = (): Promise<never> => {
        self.pickers++;
        return Promise.reject(new DOMException("files come and go through the panel's Open… and Save", "AbortError"));
      };
    }
    const Input = w.HTMLInputElement?.prototype;
    if (Input !== undefined && typeof Input.click === "function") {
      const orig = Input.click;
      Input.click = function (this: HTMLInputElement): void {
        if (this.type === "file") {
          self.pickers++;
          return;
        }
        orig.call(this);
      };
    }
  }

  async #offer(name: string, blob: Blob): Promise<void> {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    this.seen.push({ name, size: bytes.length });
    if (this.seen.length > 40) this.seen.splice(0, this.seen.length - 40);
    for (const w of [...this.#waiters]) {
      if (w.match(name)) {
        w.take({ name, bytes });
        return;
      }
    }
    if (bytes.length > 0) this.unasked?.({ name, bytes });
  }

  /** The next download whose name `match` accepts, after this call. */
  expect(match: (name: string) => boolean): Expectation {
    let waiter!: Waiter;
    const got = new Promise<CaughtDownload>((resolve) => {
      waiter = { match, take: (d) => { this.#waiters.delete(waiter); resolve(d); } };
    });
    this.#waiters.add(waiter);
    return { got, cancel: () => void this.#waiters.delete(waiter) };
  }
}

/** The one set of hooks of this document. */
export const pageHooks = new PageHooks();
