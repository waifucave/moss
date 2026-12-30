// An app's side of one release for everything (spec §3.1; RL; shared by MOSS and MOSS Code since lane PK): what the app writes under the home at every start, what it
// does when the engine says it is behind, and what it says while a newer app brings its engine.
//
//   * `writeOwnRecord`: `<home>/apps/<program>.json`, whole through a rename, for the user alone, at every start and before
//     any engine runs (the engine reads it when this app, ahead of it, asks `release.bring`). Never throws.
//   * `ReleaseCatchUp`: the app is BEHIND (the new engine refused the hello): it shows
//     that it is updating, checks for its update, installs it as soon as it is downloaded (the engine already refuses this app,
//     so there is no work of this app's to wait for) and relaunches. Offline, it does not connect until it can: it says so
//     plainly and checks again. The dial itself stops meanwhile (`Pair.holdForUpdate`).
//   * `BringWatch`: the app is AHEAD (served the release door only): it asks `release.bring`, says it waits for work to finish,
//     and offers "Switch now" (`now: true`); the engine's `release_changed` events keep the counts current.
// The notice is data (`ReleaseNotice`); the root draws it (core/root.ts) from `registry.state`.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import type { Unnoted } from "./install-attempts";
import { AppInstallRecord, compareReleases, MOSS_ERR, SemverVersion, type Program } from "@waifucave/moss-protocol";

export type ReleaseNotice =
  | { kind: "updating"; phase: "checking" | "downloading" | "installing"; needs: string }
  | { kind: "offline"; needs: string }
  | { kind: "cannot"; needs: string; command?: string; way?: UpdateWay; /** `back`: the version they went back from. */ from?: string; /** `notes`: the folder, and what the system said. */ folder?: string; why?: string; /** `room`, `engine`: how much more room the disk needs, where that is known. */ missing?: string }
  | { kind: "waiting"; incoming: string; turns: number; agents: number }
  | { kind: "switching"; incoming: string }
  /** The switch went on and the new engine hasn't answered: said plainly, with a way to ask again (`BringWatch.retry`). */
  | { kind: "engine-down"; incoming: string };

/** What the person can do when the app can't bring its update in by itself: install a downloaded copy over this one (an install came to nothing),
 *  update through apt or dnf, move the app out of the disk image it runs from, make room on the disk, press for the version they went back from
 *  (`back`), or let the app write in its folder again (`notes`). The two of an app that is ahead: its engine wasn't put in place, and the app asks again
 *  by itself (`engine`), or something was stopped for it already, and the person opens the app again (`engine-stuck`). */
export type UpdateWay = "download" | "packages" | "place" | "room" | "back" | "notes" | "engine" | "engine-stuck";

/** An install that started quits the app within this (macOS's Squirrel first fetches it from electron-updater). */
export const INSTALL_QUIT_MS = 120_000;

/** What an update check found (updater.ts's `checkNow`). `packages`, `place`, `room`: this copy can't take one, and why (`UpdateWay`). */
export type UpdateOutcome =
  | { kind: "packages" | "place" }
  /** `missing`: how much more room it needs, as a person reads it, where that is known. */
  | { kind: "room"; missing?: string }
  | { kind: "ready"; version: string }
  | { kind: "none" }
  | { kind: "offline" }
  | { kind: "failed"; why: string }
  | { kind: "unavailable" };

/** The app's release: its version, or a test build's stamp (read by index.ts under the test-build define). */
export function appRelease(version: string, testStamp: string | undefined): string {
  return testStamp !== undefined && SemverVersion.safeParse(testStamp).success ? testStamp : version;
}

/** The folder, install path or AppImage an app runs from, which its record names: macOS `<name>.app` (three folders up from
 *  the executable), an AppImage's own file, otherwise the folder the executable is in. */
export function bundlePathOf(exe: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  if (platform === "darwin") {
    const m = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(exe);
    if (m !== null) return m[1]!;
  }
  if (platform === "linux" && typeof env.APPIMAGE === "string" && env.APPIMAGE !== "") return env.APPIMAGE;
  return dirname(exe);
}

export function recordPath(home: string, program: Program): string {
  return join(home, "apps", `${program}.json`);
}

/** The host helper an app bundle carries on macOS (`<App>.app/Contents/Frameworks/MOSS Host[ Dev].app`): the engine's own
 *  rule (packages/core/src/host/world.ts `hostHelperPath`; apps/moss's test holds the two equal). */
export function hostHelperIn(bundlePath: string, profile: "dist" | "dev"): string {
  // A macOS bundle path, joined with `/` on every OS, as the engine's own rule does.
  return posix.join(bundlePath, "Contents", "Frameworks", profile === "dev" ? "MOSS Host Dev.app" : "MOSS Host.app");
}

/** Writes this app's record under the home; false (and a line in the log) when it couldn't. `carries` says what this copy
 *  holds (default: both, as every packaged app does since lane PK): the engine starts the host only from a record that
 *  carries it. */
export function writeOwnRecord(home: string, o: { program: Program; bundlePath: string; release: string; build?: string; now?: number; carries?: { engine: boolean; host: boolean } }, log: (line: string) => void): boolean {
  try {
    const record = AppInstallRecord.parse({
      record: 1, program: o.program, bundlePath: o.bundlePath, release: o.release, ...(o.build !== undefined ? { build: o.build } : {}),
      carries: o.carries ?? { engine: true, host: true }, seenAt: o.now ?? Date.now(),
    });
    const path = recordPath(home, o.program);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
    return true;
  } catch (err) {
    log(`release: this app's record was not written: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/** What a refused hello carried (`ReleaseRefusal`), or undefined when the error is another one. */
export function behindFrom(err: unknown): { engine: string; client: string; needs: string } | undefined {
  const e = err as { code?: unknown; data?: unknown } | null;
  if (e === null || typeof e !== "object" || e.code !== MOSS_ERR.RELEASE_REFUSED) return undefined;
  const d = e.data as { engine?: unknown; client?: unknown; needs?: unknown } | undefined;
  return typeof d?.needs === "string" && typeof d.engine === "string" && typeof d.client === "string" ? { engine: d.engine, client: d.client, needs: d.needs } : undefined;
}

export interface CatchUpDeps {
  /** The updater's check and download (`Updater.checkNow`). */
  check(): Promise<UpdateOutcome>;
  /** Installs the downloaded update now and relaunches (`Updater.install(true)`); false when it couldn't start. */
  install(): boolean;
  /** Asked just before the install quits the app: false (the person kept the app open, because a panel holds work not yet saved) waits
   *  `retryMs` and goes round again, asking nothing more until nothing is held (the app's own answer decides). Absent: always yes. */
  mayInstall?(): Promise<boolean>;
  /** Whether this version may be installed now; false after installs of it that came to nothing (`InstallAttempts`). Absent: always. */
  mayTry?(version: string): boolean;
  /** An install of this version starts now (`InstallAttempts.began`). False: it couldn't be noted, and then nothing is installed. */
  began?(version: string): boolean;
  /** Why it couldn't be noted. Absent: the disk is full. */
  whyNot?(): Unnoted | undefined;
  /** The try that was noted is called off (the person kept the app open). */
  withdrawn?(): void;
  /** The version the person went back from, when `version` is that one or older (`WentBack`): it is installed at their press only. */
  heldBack?(version: string): string | undefined;
  /** The install did not start (`install()` said false, or the app still runs after INSTALL_QUIT_MS): whatever was released for it (a yes to losing unsaved work) is held again. */
  installFailed?(): void;
  notice(n: ReleaseNotice | undefined): void;
  /** Runs `fn` after `ms`. */
  after(ms: number, fn: () => void): void;
  /** How long before the next check when the last found nothing, was offline, or failed. */
  retryMs?: number;
  /** The command that takes the home's engine out so this app installs its own (`moss-core engine reset`): the way out the notice names. */
  resetCommand?(): string | undefined;
  log(line: string): void;
}

export const CATCH_UP_RETRY_MS = 30_000;
/** Between looks while an install that came to nothing isn't tried again yet: each look reads the whole download once more. */
export const CATCH_UP_HELD_MS = 10 * 60_000;

/** The app that is behind: updates itself before it connects. */
export class ReleaseCatchUp {
  #running = false;
  #needs: string | undefined;
  /** The person pressed to install the version they went back from. */
  #pressed = false;
  #wake: (() => void) | undefined;
  /** The notice with its button is up: from the look that found that version until the next one has said something else. */
  #offers = false;
  constructor(private readonly d: CatchUpDeps) {}

  /** The person's "Install" for the version they went back from; nothing when it isn't what the app waits for. Pressed while the app looks again, it
   *  installs as that look ends. */
  press(): void {
    if (!this.#offers || this.#pressed) return;
    this.#pressed = true;
    this.d.notice({ kind: "updating", phase: "checking", needs: this.#needs! });
    this.#wake?.();
  }

  get active(): boolean { return this.#running; }

  #way(): { command?: string } {
    const c = this.d.resetCommand?.();
    return c === undefined ? {} : { command: c };
  }

  /** Starts (or, if one runs for an older `needs`, follows) the catch-up. Idempotent. */
  start(needs: string): void {
    this.#needs = needs;
    if (this.#running) return;
    this.#running = true;
    void this.#loop();
  }

  async #loop(): Promise<void> {
    for (;;) {
      const needs = this.#needs!;
      // The button stays while the app looks again at a version that waits for the press.
      if (!this.#offers || this.#pressed) this.d.notice({ kind: "updating", phase: "checking", needs });
      let r: UpdateOutcome;
      try { r = await this.d.check(); } catch (err) { r = { kind: "failed", why: err instanceof Error ? err.message : String(err) }; }
      if (r.kind === "ready" && SemverVersion.safeParse(r.version).success && compareReleases(r.version, this.#needs!) >= 0) {
        const from = this.#pressed ? undefined : this.d.heldBack?.(r.version);
        if (from !== undefined) {
          this.d.log(`release: the person went back from ${from}; ${r.version} waits for their press`);
          if (!this.#offers) this.d.notice({ kind: "cannot", needs, way: "back", from, ...this.#way() });
          this.#offers = true;
          await new Promise<void>((resolve) => { this.#wake = resolve; this.d.after(CATCH_UP_HELD_MS, resolve); });
          this.#wake = undefined;
          continue;
        }
        this.#offers = false;
        if (!this.#pressed && this.d.mayTry?.(r.version) === false) {
          this.d.log(`release: ${r.version} was installed and isn't here: the person is told, and it is tried again later`);
          this.d.notice({ kind: "cannot", needs, way: "download" });
          await new Promise<void>((resolve) => this.d.after(CATCH_UP_HELD_MS, resolve));
          continue;
        }
        this.#pressed = false;
        // Noted before the question: a yes is never asked for an install that then can't begin.
        if (this.d.began?.(r.version) === false) {
          // The app that starts next wouldn't know of this try, and would try again at once.
          const why = this.d.whyNot?.() ?? { room: true };
          this.d.log("release: the try can't be noted; nothing is installed until it can");
          this.d.notice(why.room ? { kind: "cannot", needs, way: "room" } : { kind: "cannot", needs, way: "notes", folder: why.folder, why: why.why });
          await new Promise<void>((resolve) => this.d.after(CATCH_UP_HELD_MS, resolve));
          continue;
        }
        const go = this.d.mayInstall === undefined ? true : await this.d.mayInstall().catch(() => false);
        if (!go) {
          this.d.withdrawn?.();
          // The person kept the app open: the update waits, with the notice still saying it is behind, and asks again later.
          this.d.log("release: the update waits: a panel holds work that isn't saved and the person kept the app open");
          this.d.notice({ kind: "updating", phase: "checking", needs });
          await new Promise<void>((resolve) => this.d.after(this.d.retryMs ?? CATCH_UP_RETRY_MS, resolve));
          continue;
        }
        this.d.notice({ kind: "updating", phase: "installing", needs });
        // The app quits and the new one starts; this notice stays until then. Still here long after: the install failed without a word.
        const started = this.d.install();
        if (started) await new Promise<void>((resolve) => this.d.after(INSTALL_QUIT_MS, resolve));
        this.d.log(`release: the update downloaded but ${started ? "the app still runs" : "did not start installing"}; checking again later`);
        this.d.installFailed?.();
      } else {
        this.#offers = false;
        this.d.log(`release: looking for release ${needs}: ${r.kind}${r.kind === "failed" ? ` (${r.why.slice(0, 160)})` : ""}`);
        // Offline: says so plainly and does not connect. Anything else: this build can't reach it.
        this.d.notice(r.kind === "offline" ? { kind: "offline", needs }
          : r.kind === "packages" || r.kind === "place" || r.kind === "room" ? { kind: "cannot", needs, way: r.kind, ...(r.kind === "room" && r.missing !== undefined ? { missing: r.missing } : {}) }
          : { kind: "cannot", needs, ...this.#way() });
      }
      await new Promise<void>((resolve) => this.d.after(this.d.retryMs ?? CATCH_UP_RETRY_MS, resolve));
    }
  }
}

/** How long the engine may take to answer `release.bring`: it copies the new engine and the programs beside it and starts it once to ask its version,
 *  which under a virus scanner takes longer than an ordinary call. Given up too early, the window said the update couldn't be installed while it was. */
export const BRING_ANSWER_MS = 120_000;
/** A switch's new engine has not answered after this long: the app starts it through the OS itself (S2). */
export const SWITCH_START_MS = 8_000;
/** ... and after this long it says so, with a way to try again. */
export const SWITCH_GIVE_UP_MS = 45_000;
/** A refused `release.bring` is asked again after this long, then after twice as long each time, at most the second: the engine copies and checks a whole
 *  engine for each. */
export const BRING_AGAIN_MS = 5 * 60_000, BRING_AGAIN_MOST_MS = 60 * 60_000;

export interface BringDeps {
  /** Runs `fn` after `ms`; returns the cancel (default: a timer). */
  after?(ms: number, fn: () => void): () => void;
  /** Starts the engine through the OS, registering the login item first when there is none (login.ts `startEngineThroughOs`). */
  startEngine?(): Promise<unknown>;
  /** `release.bring` on the door connection. */
  bring(p: { release: string; bundlePath: string; now?: boolean }): Promise<{ state: "waiting" | "switching" }>;
  /** The engine did not take the switch: what a yes released is held again. */
  failed?(): void;
  /** How much more room the engine of the app at `bundlePath` needs, as a person reads it; undefined when there is room (room.ts). */
  room?(bundlePath: string): string | undefined;
  notice(n: ReleaseNotice | undefined): void;
  resetCommand?(): string | undefined;
  log(line: string): void;
}

/** The app that is ahead: asks for its engine to be brought in, and says what it waits for. */
export class BringWatch {
  #incoming: { release: string; bundlePath: string } | undefined;
  /** The engine said it is switching: from then until the new one answers, a lost connection is expected and then watched. */
  #switching = false;
  #cancels: (() => void)[] = [];
  /** The engine refused the last ask, and when it is asked again. */
  #refused = false;
  #again: (() => void) | undefined;
  #againMs = BRING_AGAIN_MS;
  constructor(private readonly d: BringDeps) {}

  get active(): boolean { return this.#incoming !== undefined; }

  async start(release: string, bundlePath: string): Promise<void> {
    this.#clear();
    this.#switching = false;
    this.#refused = false;
    this.#againMs = BRING_AGAIN_MS;
    this.#incoming = { release, bundlePath };
    this.d.notice({ kind: "waiting", incoming: release, turns: 0, agents: 0 });
    await this.#ask(false);
  }

  /** The person's "Switch now". */
  async switchNow(): Promise<void> {
    if (this.#incoming !== undefined) await this.#ask(true);
  }

  async #ask(now: boolean): Promise<void> {
    const i = this.#incoming!;
    this.#again?.();
    this.#again = undefined;
    // Looked for before the engine is asked, so nothing waits or stops for a copy that has no room.
    const missing = this.d.room?.(i.bundlePath);
    if (missing !== undefined) {
      this.d.log(`release: the new engine has no room: ${missing} more is needed`);
      this.#failed(true, missing);
      return;
    }
    try {
      const r = await this.d.bring({ release: i.release, bundlePath: i.bundlePath, ...(now ? { now: true } : {}) });
      if (this.#incoming !== i) return;
      if (r.state === "switching") this.#switch();
      // Its event may have said more already (what it waits for).
      else if (this.#refused) this.d.notice({ kind: "waiting", incoming: i.release, turns: 0, agents: 0 });
      this.#refused = false;
    } catch (err) {
      if (this.#incoming !== i) return;
      // Refused before anything waited or stopped. The reason may pass (no room, a file in use), so it is asked again.
      this.d.log(`release: the engine did not take release.bring: ${err instanceof Error ? err.message : String(err)}`);
      this.#failed(true);
    }
  }

  /** The engine isn't in: asked again later, each time later, where nothing was stopped for it; else the person is told what to do. */
  #failed(again: boolean, missing?: string): void {
    const command = this.d.resetCommand?.();
    this.d.failed?.();
    this.d.notice({ kind: "cannot", needs: this.#incoming!.release, way: again ? "engine" : "engine-stuck", ...(command !== undefined ? { command } : {}), ...(missing !== undefined ? { missing } : {}) });
    if (!again) return;
    this.#refused = true;
    this.#again = this.#after(this.#againMs, () => void this.#ask(false));
    this.#againMs = Math.min(2 * this.#againMs, BRING_AGAIN_MOST_MS);
  }

  /** A `release_changed` event (areas: `release`), already parsed. */
  event(e: { state: string; incoming?: string; waitingFor?: { turns: number; agents: number }; nothingStopped?: true }): void {
    if (this.#incoming === undefined) return;
    if (e.state === "waiting") this.#refused = false;
    if (e.state === "waiting") this.d.notice({ kind: "waiting", incoming: this.#incoming.release, turns: e.waitingFor?.turns ?? 0, agents: e.waitingFor?.agents ?? 0 });
    else if (e.state === "switching") this.#switch();
    else if (e.state === "current") {
      this.#clear();
      this.#switching = false;
      // The switch began and the copy didn't come in (a full disk, a file in use). An older engine doesn't say whether it had stopped anything.
      this.#failed(e.nothingStopped === true);
    }
  }

  #switch(): void {
    this.#switching = true;
    this.d.notice({ kind: "switching", incoming: this.#incoming!.release });
  }

  /** The connection's state, from the pair: through a switch the engine goes away and the new one comes up (S2, S3). The notice stays
   *  up the whole time and clears only when the new connection says `same` (`done`). If no engine answers within `SWITCH_START_MS` the
   *  app starts it through the OS itself (an engine nothing supervises is not restarted by its own exit); within `SWITCH_GIVE_UP_MS`
   *  the notice says it is not answering and offers "Try again" (`retry`). */
  connection(up: boolean): void {
    if (this.#incoming === undefined || !this.#switching) return;
    if (up) this.#clear();
    else if (this.#cancels.length === 0) this.#arm(SWITCH_START_MS);
  }

  /** The person's "Try again" after the notice said the new engine did not answer. */
  async retry(): Promise<void> {
    if (this.#incoming === undefined || !this.#switching) return;
    this.#clear();
    this.d.notice({ kind: "switching", incoming: this.#incoming.release });
    this.#arm(0);
  }

  #after(ms: number, fn: () => void): () => void {
    if (this.d.after !== undefined) return this.d.after(ms, fn);
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  }

  #arm(startAfterMs: number): void {
    const after = this.#after.bind(this);
    const incoming = this.#incoming!.release;
    this.#cancels.push(after(startAfterMs, () => {
      this.d.log("release: no engine answers after the switch; starting it through the OS");
      void Promise.resolve(this.d.startEngine?.()).catch((err: unknown) => this.d.log(`release: starting the engine failed: ${err instanceof Error ? err.message : String(err)}`));
    }));
    this.#cancels.push(after(SWITCH_GIVE_UP_MS, () => { if (this.#incoming !== undefined) this.d.notice({ kind: "engine-down", incoming }); }));
  }

  #clear(): void {
    for (const c of this.#cancels.splice(0)) c();
    this.#again?.();
    this.#again = undefined;
  }

  /** The engine is the app's release now (the connection came back served): nothing waits. */
  done(): void {
    this.#clear();
    this.#switching = false;
    this.#incoming = undefined;
    this.d.notice(undefined);
  }
}

/** A test build's stand-in for the update server (read by index.ts under the test-build define: offline, none, failed, ready:<version>): no real
 *  update is ever fetched. Read only by a test-marked build (the caller passes `env` only then). */
export function testUpdateOutcome(v: string | undefined): UpdateOutcome | undefined {
  if (v === undefined) return undefined;
  if (v.startsWith("ready:")) return { kind: "ready", version: v.slice(6) };
  return v === "offline" || v === "none" ? { kind: v } : { kind: "failed", why: "a test's stand-in" };
}

export interface ReleaseDeps {
  /** A test build's stand-ins (index.ts reads them under the test-build define, so a release build holds none): the update
   *  server's outcome and the wait between looks. Undefined in a release build. */
  stand?: { outcome?: string | undefined; retryMs?: string | undefined };
  updater(): { checkNow(): Promise<UpdateOutcome>; install(now: boolean): boolean } | undefined;
  /** Resolves once `updater` is there (it loads while the engine is dialled, and a hello can be refused before): awaited by each check. */
  updaterReady?(): Promise<unknown> | undefined;
  mayTry?(version: string): boolean;
  began?(version: string): boolean;
  whyNot?(): Unnoted | undefined;
  withdrawn?(): void;
  heldBack?(version: string): string | undefined;
  /** Whether the install that quits the app may go on (asks the person when a panel holds unsaved work); absent: yes. */
  mayInstall?(): Promise<boolean>;
  /** The install (or the engine's switch) did not start: what a yes released is held again. */
  installFailed?(): void;
  /** The command that takes the home's engine out so this app installs its own (`moss-core engine reset`). */
  resetCommand?(): string | undefined;
  /** Starts the engine through the OS (a switch whose new engine hasn't answered). */
  startEngine?(): Promise<unknown>;
  /** A timer (tests drive it). */
  after?(ms: number, fn: () => void): () => void;
  /** `release.bring` on the pair's connection. */
  bring(p: { release: string; bundlePath: string; now?: boolean }): Promise<{ state: "waiting" | "switching" }>;
  /** How much more room this app's engine needs under the home (room.ts's `engineRoomMissing`), as a person reads it. */
  engineRoom?(bundlePath: string): string | undefined;
  /** The notice changed: the window and the tray say it. */
  changed(n: ReleaseNotice | undefined): void;
  log(line: string): void;
}

/** What the app holds of its release: the notice, the catch-up of an app that is behind, the watch of one that is ahead. */
export function createRelease(d: ReleaseDeps) {
  let current: ReleaseNotice | undefined;
  const notice = (n: ReleaseNotice | undefined): void => {
    current = n;
    d.log(`release: ${n === undefined ? "no notice" : `notice ${n.kind}${"phase" in n ? ` (${n.phase})` : ""}`}`);
    d.changed(n);
  };
  const stand = testUpdateOutcome(d.stand?.outcome);
  const retry = Number(d.stand?.retryMs);
  const catchUp = new ReleaseCatchUp({
    check: async () => {
      if (stand !== undefined) return stand;
      await d.updaterReady?.();
      return (await d.updater()?.checkNow()) ?? { kind: "unavailable" };
    },
    install: () => {
      if (stand !== undefined) { d.log("release: a test build's stand-in update installs here (nothing is installed)"); return true; }
      return d.updater()?.install(true) ?? false;
    },
    ...(d.mayInstall ? { mayInstall: d.mayInstall } : {}),
    ...(d.installFailed ? { installFailed: d.installFailed } : {}),
    ...(d.mayTry ? { mayTry: d.mayTry } : {}),
    ...(d.began ? { began: d.began } : {}),
    ...(d.whyNot ? { whyNot: d.whyNot } : {}),
    ...(d.withdrawn ? { withdrawn: d.withdrawn } : {}),
    ...(d.heldBack ? { heldBack: d.heldBack } : {}),
    notice,
    after: (ms, fn) => { setTimeout(fn, retry > 0 && ms !== INSTALL_QUIT_MS ? retry : ms); },
    ...(d.resetCommand ? { resetCommand: d.resetCommand } : {}),
    log: d.log,
  });
  const bringWatch = new BringWatch({ bring: d.bring, ...(d.engineRoom ? { room: d.engineRoom } : {}), ...(d.installFailed ? { failed: d.installFailed } : {}), notice, ...(d.startEngine ? { startEngine: d.startEngine } : {}), ...(d.after ? { after: d.after } : {}), ...(d.resetCommand ? { resetCommand: d.resetCommand } : {}), log: d.log });
  // An incoming release can still fail, or wait hours for a turn. Only a
  // refused hello after the switch means this window is actually behind.
  const event = (own: string, e: Parameters<BringWatch["event"]>[0]): void => {
    if (bringWatch.active) return bringWatch.event(e);
    if (catchUp.active) return;
    if (e.state === "current") notice(undefined);
    else if (e.incoming !== undefined && compareReleases(e.incoming, own) > 0) {
      notice({ kind: "updating", phase: "checking", needs: e.incoming });
    }
  };
  return { catchUp, bringWatch, event, notice: () => current };
}
