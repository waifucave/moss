// MOSS's side of one release for everything (spec §3.1 "One release for everything"; R4; lane PK). The logic is the apps'
// shared one (`@waifucave/moss-app-release/release`: `createRelease`, its `ReleaseCatchUp` and `BringWatch`), the same MOSS
// Code runs; this file says it in MOSS's words and offers the person's two choices:
//
//   * BEHIND (the hello was refused, or `release_changed` says a newer app brings a newer engine): MOSS updates itself before it
//     connects. Its window says it is updating, or plainly that it is offline and connects once it has updated, or that it
//     can't update (and the command that starts over with this copy's engine).
//   * AHEAD (served the release door only): MOSS asks the engine to bring its release (`release.bring`, from its own bundle),
//     says it waits for work to finish, and offers "Switch now"; through the switch, if the new engine never answers, it says
//     so and offers "Try again".
//
// The window draws the words in its connection banner (shared/view.ts `connection.reason`); the two choices are a sheet on
// MOSS's window (index.ts), since MOSS's window draws no button of the engine's.
// Pure: the tests drive it under Bun.
import type { ReleaseNotice } from "@waifucave/moss-app-release/release";
import type { InstallGateDeps, UpdateStand } from "@waifucave/moss-app-release/updater";
import type { ConnectionKind, MossView } from "../shared/view";

import { windowList } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { windowText as t } from "../shared/window-words";

/** The same release notice supplies the banner and the detail in the native sheet. */
export function releaseBanner(n: ReleaseNotice): { kind: ConnectionKind; reason: string } {
  switch (n.kind) {
    case "updating":
      return { kind: "behind", reason: t(n.phase === "installing" ? "moss.bots.release.installing" : "moss.bots.release.updating", { needs: n.needs }) };
    case "offline":
      return { kind: "behind", reason: t("moss.bots.release.offline", { needs: n.needs }) };
    case "cannot":
      if (n.way === "notes") return { kind: "behind", reason: t("moss.bots.release.notes", { needs: n.needs, folder: n.folder ?? "", why: n.why ?? "" }) };
      if (n.way === "back") return { kind: "behind", reason: t("moss.bots.release.back", { needs: n.needs, from: n.from ?? n.needs }) + (n.command === undefined ? "" : t("moss.bots.release.command", { command: n.command })) };
      if (n.way === "room" && n.missing !== undefined) return { kind: "behind", reason: t("moss.bots.release.roomBy", { needs: n.needs, missing: n.missing }) };
      if (n.way === "engine" && n.missing !== undefined) return { kind: "connecting", reason: t("moss.bots.release.engineRoom", { needs: n.needs, missing: n.missing }) };
      if (n.way === "engine" || n.way === "engine-stuck") return { kind: "connecting", reason: t(`moss.bots.release.${n.way}`, { needs: n.needs }) + (n.command === undefined ? "" : t("moss.bots.release.engineCommand", { command: n.command })) };
      if (n.way !== undefined) return { kind: "behind", reason: t(`moss.bots.release.${n.way}`, { needs: n.needs }) };
      return { kind: "behind", reason: t("moss.bots.release.cannot", { needs: n.needs }) + (n.command === undefined ? "" : t("moss.bots.release.command", { command: n.command })) };
    case "waiting": {
      const work: string[] = [];
      if (n.turns > 0) work.push(t("moss.bots.release.replies", { count: n.turns }));
      if (n.agents > 0) work.push(t("moss.bots.release.agents", { count: n.agents }));
      return { kind: "connecting", reason: t(work.length ? "moss.bots.release.working" : "moss.bots.release.waiting", { incoming: n.incoming, work: windowList(work, work.join(" and ")) }) };
    }
    case "switching":
      return { kind: "starting-engine", reason: t("moss.bots.release.switching", { incoming: n.incoming }) };
    case "engine-down":
      return { kind: "unavailable", reason: t("moss.bots.release.down", { incoming: n.incoming }) };
  }
}

/** The title the notice has on the start page's card, and whether it asks something of the person (then the card offers another environment and the
 *  settings too). A new engine that hasn't answered is said as any engine that doesn't start. */
export function releaseCard(n: ReleaseNotice): Pick<MossView["connection"], "title" | "asks"> {
  switch (n.kind) {
    case "updating": return { title: t("moss.bots.release.titleUpdating") };
    case "waiting": return { title: t("moss.bots.release.titleNewer") };
    case "switching": return { title: t("moss.bots.release.titleSwitching") };
    case "engine-down": return { title: t("moss.bots.release.retryTitle"), asks: true };
    default: return { title: t(n.kind === "cannot" && (n.way === "engine" || n.way === "engine-stuck") ? "moss.bots.release.titleEngine" : "moss.bots.release.titleNeeded"), asks: true };
  }
}

/** The window's line for a version the person went back from, which only their press installs: what is ready and why it waits, with its button;
 *  once pressed, what it waits for. While MOSS is behind its engine the connection's own line says it, and gets the button. */
export function updateLine(notice: ReleaseNotice | undefined, stand: UpdateStand, version: string | undefined, from: string | undefined): MossView["update"] {
  if (notice?.kind === "cannot" && notice.way === "back") return { button: t("moss.bots.release.install") };
  if (from === undefined || version === undefined) return undefined;
  if (stand.kind === "ready") return stand.back === true ? { text: t("moss.bots.release.offered", { version, from }), button: t("moss.bots.release.install") } : undefined;
  if (stand.kind === "waiting") return { text: t(stand.busy.length > 0 && stand.busy.every((b) => b.startsWith("unsaved:")) ? "moss.bots.release.unsaved" : "moss.bots.pages.update", { version }) };
  return stand.kind === "installing" ? { text: t("moss.bots.release.installing", { needs: version }) } : undefined;
}

export function releaseChoice(n: ReleaseNotice | undefined): { act: "switch" | "retry"; message: string; detail: string; buttons: [string, string] } | undefined {
  if (n?.kind === "waiting") return {
    act: "switch", message: t("moss.bots.release.switchTitle"), detail: t("moss.bots.release.switchDetail", { reason: releaseBanner(n).reason }),
    buttons: [t("moss.bots.release.switch"), t("moss.bots.release.wait")],
  };
  if (n?.kind === "engine-down") return {
    act: "retry", message: t("moss.bots.release.retryTitle"), detail: releaseBanner(n).reason,
    buttons: [t("moss.bots.release.retry"), t("moss.bots.release.later")],
  };
  return undefined;
}

/** Whether a new notice asks the person again: a new kind of choice, or the same one for another release (the waiting counts
 *  changing doesn't ask twice). */
export function asksAgain(before: ReleaseNotice | undefined, now: ReleaseNotice | undefined): boolean {
  const a = releaseChoice(before), b = releaseChoice(now);
  if (b === undefined) return false;
  if (a === undefined || a.act !== b.act) return true;
  const rel = (n: ReleaseNotice | undefined) => (n !== undefined && "incoming" in n ? n.incoming : undefined);
  return rel(before) !== rel(now);
}

// ---- When MOSS's own downloaded update installs (lane PK) ----
// MOSS is often the bundle the background host runs from (the newest record), and §3.1 says an app update that replaces that
// bundle stops the host first. So MOSS installs only as MOSS Code does, through the shared `InstallGate`: at the engine's
// first idle moment (`update.status`), once the engine agrees (`update.apply` answers `now`) and takes MOSS's exit for the
// update (`pair.exiting {update}`), after the engine (and with it the host) has gone; then MOSS relaunches, and the new MOSS
// starts the engine again through the OS. Never at the person's Quit: quitting MOSS stops no work, so the host would still run.
export interface MossInstallGateDeps {
  /** MOSS's editor can still hold an edit even when the engine reports idle. */
  dirty?(): boolean;
  /** MOSS's live connection to the engine, if any. */
  client(): { request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> } | undefined;
  /** Stops MOSS's side (its connection and presence) before the install. */
  stopApp(): void;
  /** Resolves once the engine answers no more and its process has ended (bounded). */
  engineGone(): Promise<boolean>;
  /** The updater's quit-and-install; false when it couldn't start. */
  install(relaunch: boolean): boolean;
  recover(relaunch: boolean, why: string): void;
  /** What came of earlier installs of this version (`InstallAttempts`). */
  mayTry?(version: string): boolean;
  /** Whether the person went back from this version (`WentBack`). */
  heldBack?(version: string): boolean;
  /** Where the update stands changed. */
  changed?(stand: UpdateStand): void;
  began?(version: string): boolean;
  withdrawn?(): void;
  notBegun?(version: string): void;
  /** Whether no engine runs at all. */
  engineDown?(): Promise<boolean>;
  after(ms: number, fn: () => void): void;
  every(ms: number, fn: () => void): () => void;
  log(line: string): void;
}

/** The shared gate's dependencies, from MOSS's connection. */
export function mossInstallGateDeps(d: MossInstallGateDeps): InstallGateDeps {
  return {
    status: async () => {
      if (d.dirty?.()) return { idle: false, busy: ["unsaved:1"] };
      const r = await d.client()?.request<{ idle?: unknown; busy?: unknown }>("update.status", {}, 5_000);
      return typeof r?.idle === "boolean" ? { idle: r.idle, busy: Array.isArray(r.busy) ? r.busy.map(String) : [] } : undefined;
    },
    apply: async () => {
      if (d.dirty?.()) return "when-idle";
      const r = await d.client()?.request<{ at?: unknown }>("update.apply", {}, 15_000);
      return r?.at === "now" || r?.at === "when-idle" ? r.at : undefined;
    },
    exiting: async () => {
      if (d.dirty?.()) return false;
      const c = d.client();
      if (c === undefined) return false;
      try {
        await c.request("pair.exiting", { reason: "update" }, 3_000);
        return true;
      } catch (err) {
        d.log(`updater: pair.exiting{update} refused or not answered: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      }
    },
    stopApp: d.stopApp,
    daemonGone: d.engineGone,
    install: d.install,
    recover: d.recover,
    ...(d.mayTry ? { mayTry: d.mayTry } : {}),
    ...(d.heldBack ? { heldBack: d.heldBack } : {}),
    ...(d.changed ? { changed: d.changed } : {}),
    ...(d.began ? { began: d.began } : {}),
    ...(d.withdrawn ? { withdrawn: d.withdrawn } : {}),
    ...(d.notBegun ? { notBegun: d.notBegun } : {}),
    ...(d.engineDown ? { engineDown: d.engineDown } : {}),
    unsavedHere: () => d.dirty?.() === true,
    after: d.after,
    every: d.every,
    log: d.log,
  };
}
