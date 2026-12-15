// This computer's live-folder mount as the Settings row reads it (`computers.mountStatus`, and `computers_mount_changed` on each change):
// per computer, never synced. The mount is made only for a session whose recorded shell mode is by-folder; in the default attached mode
// nothing is mounted, so the row says `off` while no by-folder session needs it. On Windows the file system the mount stands on (WinFsp) is
// installed when the person picks by-folder, through one Windows prompt, and the row follows that: waiting-for-approval while the prompt is
// up, installing, then ready, or declined or failed (by-folder still works by routing without it).
import type { MountStatusKind, Os } from "@waifucave/moss-protocol";
import { shellModeOf } from "../tree/route";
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
  /** Windows: whether WinFsp is installed, read fresh. */
  winfspInstalled?: () => boolean;
  /** Windows: installs WinFsp through the one prompt; `onApproved` says the prompt was answered yes. */
  installWinFsp?: (onApproved: () => void) => Promise<WinFspSetup>;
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

  constructor(d: MountStatusDeps) {
    this.#d = d;
    this.#mode = d.mode();
  }

  /** The state now. */
  get(): MountStatus {
    const p = this.#phase;
    if (p?.kind === "waiting-for-approval") return { status: "waiting-for-approval", detail: "Windows is asking for your OK to add the file system the live folders use (WinFsp); answer its prompt to go on." };
    if (p?.kind === "installing") return { status: "installing", detail: `Adding the file system the live folders use (WinFsp, ${WINFSP_CREDIT}).` };
    if (p?.kind === "declined") return { status: "declined", detail: "You said no to Windows' prompt, so no live folder is made; by-folder still works by running each command on the computer that holds the folder." };
    if (p?.kind === "failed") return { status: "failed", detail: `The file system the live folders use couldn't be added (${p.why}); by-folder still works by running each command on the computer that holds the folder.` };
    const attached = shellModeOf(this.#d.mode()) === "attached";
    if (attached && this.#d.byFolderSessions() === 0) return { status: "off", detail: "Nothing is mounted: sessions are attached to one computer at a time." };
    const s = this.#d.support();
    if ("none" in s) return { status: "unsupported", detail: this.#d.os === "windows" ? `${s.none} (${WINFSP_REPOSITORY})` : s.none };
    return { status: "ready", detail: "Live folders are available to by-folder sessions on this computer." };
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
    const was = this.#mode;
    this.#mode = this.#d.mode();
    if (this.#mode === "by-folder" && was !== "by-folder") void this.installIfNeeded();
    else this.refresh();
  }

  /** Windows: WinFsp installed through the prompt, when absent and not already being added. */
  async installIfNeeded(): Promise<void> {
    if (this.#d.os !== "windows" || this.#d.installWinFsp === undefined || this.#installing) return;
    if (this.#d.winfspInstalled?.() === true) { this.#phase = undefined; this.refresh(); return; }
    this.#installing = true;
    this.#phase = { kind: "waiting-for-approval" };
    this.refresh();
    try {
      const r = await this.#d.installWinFsp(() => { this.#phase = { kind: "installing" }; this.refresh(); });
      this.#d.log?.(`[mounts] WinFsp: ${r.kind}${r.kind === "not-installed" ? ` (${r.why})` : ""}`);
      this.#phase = r.kind === "declined" ? { kind: "declined" } : r.kind === "not-installed" ? { kind: "failed", why: r.why } : undefined;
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
