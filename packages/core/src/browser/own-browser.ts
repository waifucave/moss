// The person's own browser, connected through its extension (OpenSky for Chrome): agents then work there in tabs of their own, behind
// what the person does. Without it their browser is an app like any other (approvals/app-access.ts); this is an improvement, never a
// condition.
//
// * **Only on the person's press** ("Connect Chrome", on a card or in Settings). It puts the small program the browser starts for the
//   extension in place, for every browser of that family that is here, opens the extension's page in the store, and opens OpenSky's
//   door for it (`opensky/browser`). The browser looks that program up at each connection, so it needs no restart.
// * **Taken back** in Settings: OpenSky's door closes, and what was put in place goes, this engine's own files alone.
// * **What the browser starts** is a file in this environment's `bin`, which nothing but the engine writes; it runs OpenSky's own host
//   script, from the build, on MOSS's plugin Bun. It is written again at each start, as an update can move either.
// * How far the extension is with the stores (`EXTENSION_STAGE`) says what is shown: nothing yet; the switch in Settings alone, which says that
//   the extension is being reviewed (the stores' reviewers try it there, in a release); or everything, the cards that offer it included.
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join, posix, win32 } from "node:path";
import { z } from "zod";
import { iconBytes, writeOwnerOnly } from "../approvals/app-access";
import type { UserRegistry } from "../platform/user-registry";
import { manifestIconOf } from "../plugin-host/ui";

/** How far the version that speaks to MOSS is: `review` in the release before it is handed in, `published` once the owner has published it. */
export type ExtensionStage = "none" | "review" | "published";
export const EXTENSION_STAGE: ExtensionStage = "review";
/** Tests: `MOSS_CONNECT_BROWSER=1` is as if it were published. */
export const extensionStage = (env: string | undefined): ExtensionStage => (env === "1" ? "published" : EXTENSION_STAGE);

export const HOST_NAME = "com.opensky.browser";
const CHROME_ID = "flfkppajaamjgfmdljlklfdffkdcmicc", EDGE_ID = "bapmmpefcbjabfdfeehimdhldpjaoemd";
export const EXTENSION_ORIGINS = [CHROME_ID, EDGE_ID].map((id) => `chrome-extension://${id}/`);

export interface BrowserKind {
  key: string;
  /** As the person calls it. */
  name: string;
  /** Its folder under Application Support, its bundle id. */
  mac?: { dir: string; app: string };
  /** Its folder under ~/.config, its program. */
  linux?: { dir: string; program: string };
  /** Its key under HKCU, its program. */
  windows?: { key: string; program: string };
}

/** The browsers the store's extension runs in, the ones a person most likely means first. */
export const BROWSERS: readonly BrowserKind[] = [
  { key: "chrome", name: "Chrome", mac: { dir: "Google/Chrome", app: "com.google.Chrome" }, linux: { dir: "google-chrome", program: "google-chrome" }, windows: { key: "Software\\Google\\Chrome", program: "chrome.exe" } },
  { key: "edge", name: "Edge", mac: { dir: "Microsoft Edge", app: "com.microsoft.edgemac" }, linux: { dir: "microsoft-edge", program: "microsoft-edge" }, windows: { key: "Software\\Microsoft\\Edge", program: "msedge.exe" } },
  { key: "brave", name: "Brave", mac: { dir: "BraveSoftware/Brave-Browser", app: "com.brave.Browser" }, linux: { dir: "BraveSoftware/Brave-Browser", program: "brave-browser" }, windows: { key: "Software\\BraveSoftware\\Brave-Browser", program: "brave.exe" } },
  { key: "vivaldi", name: "Vivaldi", mac: { dir: "Vivaldi", app: "com.vivaldi.Vivaldi" }, linux: { dir: "vivaldi", program: "vivaldi" }, windows: { key: "Software\\Vivaldi", program: "vivaldi.exe" } },
  { key: "chromium", name: "Chromium", mac: { dir: "Chromium", app: "org.chromium.Chromium" }, linux: { dir: "chromium", program: "chromium" }, windows: { key: "Software\\Chromium", program: "chromium.exe" } },
];

/** The browser an app's id names (a bundle id, a Linux program, a Windows program), when it is one of these. */
export function browserOfApp(id: string): BrowserKind | undefined {
  const file = id.split(/[\\/]/).at(-1)!.toLowerCase();
  return BROWSERS.find((b) => b.mac?.app.toLowerCase() === id.toLowerCase() || b.linux?.program === file || b.windows?.program === file);
}

export const extensionName = (b: Pick<BrowserKind, "key">): string => (b.key === "edge" ? "OpenSky for Edge" : "OpenSky for Chrome");
/** OpenSky's logo from its plugin's folder, as `settings.icon` answers a picture (OpenSky's own rows and the cards that offer its extension wear it: approvals/opensky-rows.ts); null when it can't be read. */
export async function openskyPicture(plugin: { folder: string; manifest?: unknown } | undefined): Promise<string | null> {
  const icon = manifestIconOf(plugin?.manifest);
  if (plugin === undefined || icon === undefined) return null;
  const png = await readFile(join(plugin.folder, icon)).then((b) => b.toString("base64"), () => "");
  return iconBytes(png) === undefined ? null : png;
}
export const storePage = (b: Pick<BrowserKind, "key">): string =>
  b.key === "edge" ? `https://microsoftedge.microsoft.com/addons/detail/${EDGE_ID}` : `https://chromewebstore.google.com/detail/${CHROME_ID}`;

/** What the browser starts, and what that needs: MOSS's plugin Bun, OpenSky's host script, and the socket OpenSky waits on. */
export interface HostProgram { bun: string; script: string; socket: string }

/** What this environment remembers: that the person connected it, in which browser, and that it was offered. */
export interface OwnBrowserKept { on?: boolean; browser?: string; offered?: boolean }

export interface OwnBrowserOptions {
  stage: ExtensionStage;
  platform: NodeJS.Platform;
  /** The person's home, and MOSS's. */
  home: string;
  mossHome: string;
  localAppData?: string;
  program(): Promise<HostProgram | undefined>;
  store: { load(): OwnBrowserKept; save(kept: OwnBrowserKept): void };
  /** Windows: the person's own registry keys, where each browser has one and looks for the program it starts. */
  registry: UserRegistry;
  /** Starts the browser with a page, and leaves it to the person. */
  open(argv: string[]): void;
  /** Starts OpenSky, which doesn't run until something needs it. */
  wake?(): Promise<unknown>;
  /** The settings list changed. */
  changed?(): void;
  /** The browser is connected now, or no longer. */
  connected?(yes: boolean): void;
  log?(line: string): void;
}

const Said = z.object({ version: z.literal(1), open: z.boolean(), connected: z.boolean(), extension: z.string().max(64).nullable(), browser: z.string().max(64).nullable() });
/** OpenSky's word on the connection (`notifications/opensky/browser`). */
export const connectionSaid = (said: unknown): SkyConnection | undefined => Said.safeParse(said).data;

/** Its file in this environment. */
export function fileOwnBrowserStore(mossHome: string): OwnBrowserOptions["store"] {
  const dir = join(mossHome, "rules"), file = join(dir, "own-browser.json");
  return {
    load() {
      if (!existsSync(file)) return {};
      const { on, browser, offered } = JSON.parse(readFileSync(file, "utf8")) as OwnBrowserKept;
      return { ...(on === true ? { on } : {}), ...(typeof browser === "string" ? { browser } : {}), ...(offered === true ? { offered } : {}) };
    },
    save(kept) { writeOwnerOnly(dir, file, `${JSON.stringify(kept)}\n`); },
  };
}

/** How OpenSky is asked (the channel its last word came on). */
export type AskSky = (method: string, params: Record<string, unknown>) => Promise<unknown>;
export interface SkyConnection { open: boolean; connected: boolean; extension: string | null; browser: string | null }

const sh = (v: string) => `'${v.replaceAll("'", `'\\''`)}'`;

/** The file the browser starts. It gets no variable of the browser's but the home, and starts in OpenSky's own folder, so that no file
 *  of the folder the browser was started in counts. */
export function launcherText(p: HostProgram, platform: NodeJS.Platform): string {
  if (platform === "win32") {
    const q = (v: string) => `"${v.replaceAll("%", "%%")}"`;
    // The command prompt reads a script in the PC's old code page: without 65001 (UTF-8) a home called "Zoë" is another folder's name.
    return ["@echo off", "setlocal", '"%SystemRoot%\\System32\\chcp.com" 65001 >nul', "set BUN_OPTIONS=", "set NODE_OPTIONS=", `set ${q(`OPENSKY_BROWSER_SOCKET=${p.socket}`)}`, `cd /d ${q(win32.dirname(p.script))}`,
      `${q(p.bun)} --no-install --no-env-file ${q(p.script)} %*`, ""].join("\r\n");
  }
  return `#!/bin/sh\ncd ${sh(posix.dirname(p.script))} || exit 1\nexec /usr/bin/env -i HOME="$HOME" PATH=/usr/bin:/bin OPENSKY_BROWSER_SOCKET=${sh(p.socket)} ${sh(p.bun)} --no-install --no-env-file ${sh(p.script)} "$@"\n`;
}

export const manifestText = (launcher: string): string => `${JSON.stringify({
  name: HOST_NAME, description: "Connects OpenSky in this browser with MOSS on this computer.", type: "stdio", path: launcher, allowed_origins: EXTENSION_ORIGINS,
}, null, 2)}\n`;

export class OwnBrowser {
  readonly #o: OwnBrowserOptions;
  #kept: OwnBrowserKept;
  #sky: AskSky | undefined;
  #now: SkyConnection = { open: false, connected: false, extension: null, browser: null };
  #work: Promise<unknown> = Promise.resolve();

  constructor(o: OwnBrowserOptions) {
    this.#o = o;
    let kept: OwnBrowserKept = {};
    try { kept = o.store.load(); } catch { o.log?.("[own browser] what was kept can't be read: it counts as not connected"); }
    this.#kept = kept;
  }

  get #path() { return this.#o.platform === "win32" ? win32 : posix; }
  get launcher(): string { return this.#path.join(this.#o.mossHome, "bin", this.#o.platform === "win32" ? "moss-browser-host.cmd" : "moss-browser-host"); }

  /** The browsers that are here. */
  async here(): Promise<BrowserKind[]> {
    const out: BrowserKind[] = [];
    for (const b of BROWSERS) if (await this.#isHere(b)) out.push(b);
    return out;
  }

  async #isHere(b: BrowserKind): Promise<boolean> {
    if (this.#o.platform === "win32") return b.windows !== undefined && this.#o.registry.has(b.windows.key);
    const folder = this.#folder(b);
    return folder !== undefined && await stat(folder).then(() => true, () => false);
  }
  #folder(b: BrowserKind): string | undefined {
    if (this.#o.platform === "darwin") return b.mac === undefined ? undefined : posix.join(this.#o.home, "Library", "Application Support", b.mac.dir);
    return b.linux === undefined ? undefined : posix.join(this.#o.home, ".config", b.linux.dir);
  }

  /** Whether this environment has it at all. */
  get shown(): boolean { return this.#o.stage !== "none"; }
  get connected(): boolean { return this.#now.connected; }

  /** Whether it can be offered: it is in the store, the person hasn't connected it, and `app` (any, without one) is a browser of these. */
  offers(app?: string): boolean { return this.#o.stage === "published" && this.#kept.on !== true && (app === undefined || browserOfApp(app) !== undefined); }
  /** The one offer in passing: true the first time only. */
  takeOffer(app: string): boolean {
    if (!this.offers(app) || this.#kept.offered === true) return false;
    this.#keep({ ...this.#kept, offered: true });
    return true;
  }

  /** For Settings: none while it isn't shown, or no such browser is here. */
  async state(): Promise<{ browser: BrowserKind; on: boolean; connected: boolean; review: boolean } | undefined> {
    if (!this.shown) return undefined;
    const here = await this.here();
    const browser = here.find((b) => b.key === this.#kept.browser) ?? here[0];
    return browser === undefined ? undefined : { browser, on: this.#kept.on === true, connected: this.#now.connected, review: this.#o.stage === "review" };
  }

  /** The person's press: everything on this side, and the extension's page in their browser. */
  connect(app?: string): Promise<BrowserKind> {
    return this.#one(async () => {
      if (!this.shown) throw new Error("This isn't available yet");
      const here = await this.here();
      const browser = here.find((b) => b === (app === undefined ? undefined : browserOfApp(app))) ?? here[0];
      if (browser === undefined) throw new Error("There is no Chrome, Edge or Brave on this environment");
      await this.#place(here);
      this.#keep({ on: true, browser: browser.key, offered: true });
      if (this.#sky === undefined) await this.#o.wake?.();
      await this.#open(true);
      if (!this.#now.connected) this.#openPage(browser);
      this.#o.changed?.();
      return browser;
    });
  }

  /** The extension's page again, for somebody who closed it. */
  async page(): Promise<void> {
    const state = await this.state();
    if (state?.on === true) this.#openPage(state.browser);
  }

  /** The person takes it back. */
  disconnect(): Promise<void> {
    return this.#one(async () => {
      this.#keep({ ...this.#kept, on: false, offered: true });
      await this.#open(false);
      await this.#unplace();
      this.#o.changed?.();
    });
  }

  /** At the engine's start: what the browser starts names this build. */
  start(): Promise<void> {
    return this.#one(async () => { if (this.shown && this.#kept.on === true) await this.#place(await this.here()); })
      .catch((err: unknown) => this.#o.log?.(`[own browser] it wasn't put in place again: ${err instanceof Error ? err.message : String(err)}`));
  }

  /** OpenSky's word on the connection, which comes at each start of it and at every change. */
  heard(said: SkyConnection, ask: AskSky): void {
    this.#sky = ask;
    const before = this.#now.connected;
    this.#now = said;
    if (!said.open && this.shown && this.#kept.on === true) void this.#open(true).catch((err: unknown) => this.#o.log?.(`[own browser] the door didn't open: ${err instanceof Error ? err.message : String(err)}`));
    if (before !== said.connected) { this.#o.connected?.(said.connected); this.#o.changed?.(); }
  }

  /** OpenSky's program ended or was let go: it holds no door and no connection now. */
  gone(): void {
    const before = this.#now.connected;
    this.#sky = undefined;
    this.#now = { open: false, connected: false, extension: null, browser: null };
    if (before) { this.#o.connected?.(false); this.#o.changed?.(); }
  }

  /** Whether the person has connected it: OpenSky then waits for their browser, called or not. */
  get on(): boolean { return this.shown && this.#kept.on === true; }

  /** One at a time, in the order they were asked. */
  #one<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.#work.then(fn, fn);
    this.#work = next.catch(() => undefined);
    return next;
  }

  #keep(kept: OwnBrowserKept): void {
    this.#o.store.save(kept);
    this.#kept = kept;
  }

  async #open(open: boolean): Promise<void> {
    if (this.#sky === undefined) return;
    const said = await this.#sky("opensky/browser", { open }) as Partial<SkyConnection> | undefined;
    if (said !== undefined) this.#now = { ...this.#now, open: said.open === true, ...(open ? {} : { connected: false }) };
  }

  async #place(browsers: readonly BrowserKind[]): Promise<void> {
    const program = await this.#o.program();
    if (program === undefined) throw new Error("OpenSky isn't running on this environment");
    await write(this.launcher, launcherText(program, this.#o.platform), 0o755);
    if (this.#o.platform === "win32") {
      const file = win32.join(this.#o.mossHome, "bin", `${HOST_NAME}.json`);
      await write(file, manifestText(this.launcher));
      for (const b of browsers) if (!this.#o.registry.set(`${b.windows!.key}\\NativeMessagingHosts\\${HOST_NAME}`, file)) throw new Error(`${b.name} couldn't be told of it`);
      return;
    }
    for (const b of browsers) await write(posix.join(this.#folder(b)!, "NativeMessagingHosts", `${HOST_NAME}.json`), manifestText(this.launcher));
  }

  /** Takes away what this engine put there; another program's file of that name stays. */
  async #unplace(): Promise<void> {
    if (this.#o.platform === "win32") {
      for (const b of await this.here()) this.#o.registry.remove(`${b.windows!.key}\\NativeMessagingHosts\\${HOST_NAME}`);
      await rm(win32.join(this.#o.mossHome, "bin", `${HOST_NAME}.json`), { force: true });
    } else {
      for (const b of await this.here()) {
        const file = posix.join(this.#folder(b)!, "NativeMessagingHosts", `${HOST_NAME}.json`);
        if (await readFile(file, "utf8").catch(() => "") === manifestText(this.launcher)) await rm(file, { force: true });
      }
    }
    await rm(this.launcher, { force: true });
  }

  #openPage(b: BrowserKind): void {
    const page = storePage(b);
    const argv = this.#o.platform === "darwin" ? ["open", "-b", b.mac!.app, page] : this.#o.platform === "win32" ? ["cmd", "/d", "/c", "start", "", b.windows!.program, page] : [b.linux!.program, page];
    try { this.#o.open(argv); } catch (err) { this.#o.log?.(`[own browser] ${b.name} didn't open the extension's page: ${err instanceof Error ? err.message : String(err)}`); }
  }
}

async function write(file: string, text: string, mode?: number): Promise<void> {
  if (await readFile(file, "utf8").catch(() => undefined) !== text) {
    await mkdir((file.includes("\\") ? win32 : posix).dirname(file), { recursive: true });
    const next = `${file}.${process.pid}.tmp`;
    await writeFile(next, text);
    await rename(next, file);
  }
  if (mode !== undefined) await chmod(file, mode);
}
