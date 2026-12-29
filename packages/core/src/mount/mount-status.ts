// This computer's live-folder mount as the Settings row reads it (`computers.mountStatus`, and `computers_mount_changed` on each change):
// per computer, never synced. The mount is made only for a session whose recorded shell mode is by-folder; in attached mode (the person's
// default) nothing is mounted, so the row says `off` while no by-folder session needs it. On
// Windows the file system the mount stands on (WinFsp) is installed through one Windows prompt, asked once at the first moment it is needed:
// when the person picks by-folder, or at the engine's start with by-folder stored; never in attached mode (the default), and not
// again after a no (a pick of by-folder is the person's own act and asks again). The row follows that: waiting-for-approval while the prompt
// is up, installing, then ready, or declined or failed (by-folder still works by routing without it).
import type { MountStatusKind, Os } from "@waifucave/moss-protocol";
import { newSessionShellMode } from "../tree/route";
import type { MountSupport } from "./manager";
import { WINFSP_CREDIT, WINFSP_REPOSITORY, type WinFspSetup } from "./winfsp-setup";

export interface MountStatus { status: MountStatusKind; detail: string }

export interface MountStatusDeps {
  os: Os;
  /** The stored `computers.mode`, as written (undefined: not set), read live. */
  mode: () => string | undefined;
  /** The by-folder sessions that use a live folder now. */
  byFolderSessions: () => number;
  /** How a live folder can be had on this computer now (read at each use: a helper installed later counts). */
  support: () => MountSupport;
  /** Windows: whether WinFsp is installed, read fresh; async, so the engine's main thread never waits on the registry. */
  winfspInstalled?: () => boolean | Promise<boolean>;
  /** Windows: installs WinFsp through the one prompt; `onApproved` says the prompt was answered yes. */
  installWinFsp?: (onApproved: () => void) => Promise<WinFspSetup>;
  /** Windows: how many OTHER computers are paired now (from the registry, in memory). The prompt is asked only once at least one is: a lone computer has
   *  nothing to mount. Without it, none. */
  others?: () => number;
  /** Windows: whether a no to the prompt was kept from an earlier run of the engine, so the engine's start doesn't ask again. Not given today: a no is
   *  kept in memory for the engine's life only (`#declinedHere`); keeping it across restarts is giving this and `rememberDecline` (a change to the
   *  home's layout, which waits on the controller's word). */
  declinedBefore?: () => boolean | Promise<boolean>;
  /** Windows: keeps a no (`declinedBefore`), and clears it at the person's own pick of by-folder. */
  rememberDecline?: (declined: boolean) => void | Promise<void>;
  emit: (status: MountStatus) => void;
  log?: (line: string) => void;
}

type Phase = { kind: "waiting-for-approval" } | { kind: "installing" } | { kind: "declined" } | { kind: "failed"; why: string };

export class MountStatusTracker {
  readonly #d: MountStatusDeps;
  #phase: Phase | undefined;
  #last = "";
  #mode: string | undefined;
  #installing = false;
  /** A no to the prompt, in memory for the engine's life: the start-up ask doesn't repeat after it (the person's own pick of by-folder asks again). */
  #declinedHere = false;
  /** The prompt was shown in this run (once: a second pairing doesn't ask again). */
  #askedHere = false;
  /** How many other computers were paired when last looked at, to see the first one arrive. */
  #lastOthers = 0;

  constructor(d: MountStatusDeps) {
    this.#d = d;
    this.#mode = d.mode();
  }

  /** The state now. */
  get(): MountStatus {
    const p = this.#phase;
    if (p?.kind === "waiting-for-approval") return { status: "waiting-for-approval", detail: "Windows is asking for your OK to add the file system the live folders use (WinFsp); answer its prompt to go on." };
    if (p?.kind === "installing") return { status: "installing", detail: `Adding the file system the live folders use (WinFsp, ${WINFSP_CREDIT}).` };
    if (p?.kind === "declined") return { status: "declined", detail: "You said no to Windows' prompt, so no live folder is made; by-folder still works by running each command on the environment that holds the folder." };
    if (p?.kind === "failed") return { status: "failed", detail: `The file system the live folders use couldn't be added (${p.why}); by-folder still works by running each command on the environment that holds the folder.` };
    const attached = newSessionShellMode(this.#d.mode()) === "attached";
    if (attached && this.#d.byFolderSessions() === 0) return { status: "off", detail: "Nothing is mounted: sessions are attached to one environment at a time." };
    const s = this.#d.support();
    if ("none" in s) return { status: "unsupported", detail: this.#d.os === "windows" ? `${s.none} (${WINFSP_REPOSITORY})` : s.none };
    return { status: "ready", detail: "Live folders are available to by-folder sessions on this environment." };
  }

  /** Something that decides the state changed (a session started or ended, the helper arrived): tells the listener once per change. */
  refresh(): void {
    const s = this.get();
    const key = `${s.status}\n${s.detail}`;
    if (key === this.#last) return;
    this.#last = key;
    this.#d.emit(s);
  }

  /** The stored setting was written: a new pick of by-folder on Windows, with WinFsp absent, installs it (one prompt). Only a CHANGE to
   *  by-folder counts: a stored default, a restart or another setting's edit never prompts. */
  settingsChanged(): void {
    const was = newSessionShellMode(this.#mode);
    this.#mode = this.#d.mode();
    // Back to attached: a no or a failure of a pick of by-folder is no longer what the row says (an install still being asked or run stays).
    if (newSessionShellMode(this.#mode) === "attached" && (this.#phase?.kind === "declined" || this.#phase?.kind === "failed")) this.#phase = undefined;
    if (this.#mode === "by-folder" && was !== "by-folder") {
      // The person's own pick: asked again even after an earlier no.
      this.#declinedHere = false;
      void Promise.resolve(this.#d.rememberDecline?.(false)).catch(() => {});
      void this.installIfNeeded();
    } else this.refresh();
  }

  /** The engine's start: with by-folder stored (the default is attached) on Windows and WinFsp missing, the same prompt as a pick of by-folder,
   *  once; not again after a no (`declinedBefore`), never in attached mode. */
  async start(): Promise<void> {
    this.#lastOthers = this.#d.others?.() ?? 0;
    await this.#askIfWanted();
  }

  /** The paired computers changed: the first other computer arriving (none before) asks, once, if by-folder is in effect and WinFsp is missing. */
  computersChanged(): void {
    const now = this.#d.others?.() ?? 0;
    const first = this.#lastOthers === 0 && now > 0;
    this.#lastOthers = now;
    if (first) void this.#askIfWanted().catch(() => {});
  }

  /** Windows, by-folder in effect, another computer paired, no no and no ask in this run: the prompt, when WinFsp is missing. */
  async #askIfWanted(): Promise<void> {
    if (this.#d.os !== "windows" || newSessionShellMode(this.#d.mode()) !== "by-folder") return;
    if ((this.#d.others?.() ?? 0) === 0 || this.#askedHere || this.#declinedHere) return;
    if (await this.#d.declinedBefore?.() === true) return;
    await this.installIfNeeded();
  }

  /** Windows: WinFsp installed through the prompt, when absent and not already being added. */
  async installIfNeeded(): Promise<void> {
    if (this.#d.os !== "windows" || this.#d.installWinFsp === undefined || this.#installing) return;
    this.#installing = true;
    try {
      if (await this.#d.winfspInstalled?.() === true) { this.#phase = undefined; this.#installing = false; this.refresh(); return; }
    } catch { /* not read: asked as if it were absent */ }
    this.#phase = { kind: "waiting-for-approval" };
    this.#askedHere = true;
    this.refresh();
    try {
      const r = await this.#d.installWinFsp(() => { this.#phase = { kind: "installing" }; this.refresh(); });
      this.#d.log?.(`[mounts] WinFsp: ${r.kind}${r.kind === "not-installed" ? ` (${r.why})` : ""}`);
      this.#phase = r.kind === "declined" ? { kind: "declined" } : r.kind === "not-installed" ? { kind: "failed", why: r.why } : undefined;
      if (r.kind === "declined") {
        this.#declinedHere = true;
        void Promise.resolve(this.#d.rememberDecline?.(true)).catch(() => {});
      }
    } catch (e) {
      this.#phase = { kind: "failed", why: e instanceof Error ? e.message : String(e) };
    } finally {
      this.#installing = false;
      this.refresh();
    }
  }
}

/** Where `computers.mountStatus` reads this computer's tracker (the daemon sets it once the mount is built). */
export const mountStatusSource: { current: MountStatusTracker | undefined } = { current: undefined };
