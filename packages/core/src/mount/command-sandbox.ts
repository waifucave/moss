// ONE COMMAND'S SANDBOX (lane XC's engine slice 2; the runtime's per-command `sandboxFor` callback, clover-sdk PR 107):
// the runtime asks the host before each sandboxed spawn of a bot's Bash and uses the WHOLE settings it gets for that
// spawn only (the file tools and the permission check keep the session's). This builds them from the session's own:
//   * Linux: one OUTER launcher stage per live point (Form A, `form-a.ts`: a fresh socketpair and token pipe for THIS
//     spawn; foreground, background and every retry make their own), and `launcher.bwrap`, the runtime's own
//     bubblewrap path, which must be one `moss-mount --bwrap-paths` accepts (otherwise there is no live folder on this
//     computer at all: the manager's support says so before any command).
//   * macOS: the session's settings as they are: its mounts are READ-ONLY in its profile and every other scratch's
//     `home/` denied (the coordinator's ruling until the grant's per-command allow lands, slice 4).
// EVERYTHING THE CALLBACK RECEIVES IS UNTRUSTED (the command text, the cwd the model moves with `cd`, `background`,
// `attempt`; `toolUseId` comes from the provider): no authority is keyed on any of it. Which points get a stage is the
// session's own state (`MountManager`), never the call's.
// A mount that never comes (the launcher's link ended without `mount.mounted`) makes that computer's place unavailable
// (`commandFailed`): the runtime refuses the run (its ready byte never came) and the bot is told once, in plain words;
// the next command runs without that mount.
import type { SandboxSettingsConfig } from "@waifucave/clover-agent-sdk";
import type { Os } from "@waifucave/moss-protocol";
import { formALink, type FdOps, type FormALink, type LauncherStage } from "./form-a";
import type { MountRequests } from "./link";
import type { MountManager, MountSupport } from "./manager";
import { REQUIRED_WINTER_AGENT_SDK, versionAtLeast } from "../runtime-sdk/versions";

/** The first agent runtime that keeps the session's non-host denies under a per-command answer (clover-sdk PR 120). */
export const PER_COMMAND_RUNTIME_MIN = "0.0.101";

/** What the runtime passes the callback (all of it untrusted). */
export interface CommandCall {
  toolUseId?: string;
  command: string;
  cwd: string;
  background: boolean;
  attempt: number;
}

/** The settings for one spawn: the session's, with the launcher (Linux) the runtime's PR 107 adds. */
export type CommandSandbox = SandboxSettingsConfig & {
  launcher?: { outer?: LauncherStage[]; inner?: LauncherStage[]; bwrap?: string; unixSockets?: "host"; fdsOwned?: boolean };
};

export interface CommandSandboxDeps {
  os: Os;
  mounts: Pick<MountManager, "prepare" | "attach" | "commandFailed">;
  /** Linux: `moss-mount` and the bubblewrap path both the launcher and the runtime accept; undefined: no Form A. */
  linux?: { mossMount: string; bwrap: string };
  /** The holder's answers for `computer`'s mount, for `session` (slice 3). */
  requests: (computer: string, session: string) => MountRequests;
  writable: (computer: string, session: string) => boolean;
  fds?: FdOps;
  log?: (line: string) => void;
  /** Tests: the link maker. */
  link?: typeof formALink;
  /** The write grants settled for exactly this call in the driver's PreToolUse (`mount/writes.ts`): taken here, they are
   *  live for its mount's requests. Keyed by the call's tool-use id and command text: they FIND the grants, they grant
   *  nothing (what was judged, on the holder, is that command text). */
  writes?: { take(session: string, toolUseId: string | undefined, command: string): unknown[] };
}

/** The engine's side of the runtime's per-command callback for one bot session. NOT YET: on macOS the per-command
 *  profile exception that lets the granting command alone write under F (every profile denies the scratch's `home/`);
 *  until it exists writes through a live folder stay off (the coordinator's ruling). */
export function commandSandboxFor(deps: CommandSandboxDeps, session: { id: string; scratch: string }, base: () => SandboxSettingsConfig) {
  const links = new Set<FormALink>();
  /** Each answer's own links, by the very answer object (the runtime's `sandboxForEnded` hands it back once its spawn
   *  is over: ended, refused, late, never spawned). Keyed by the engine's own object, never by anything the call says. */
  const byAnswer = new WeakMap<object, FormALink[]>();
  /** Links the engine itself ended before their mount came (the command ended, was refused or never spawned; the
   *  session stopped): no launcher failure, so the place stays as it is and the next command mounts anew. */
  const endedHere = new WeakSet<FormALink>();
  const sandboxFor = async (call: CommandCall): Promise<CommandSandbox> => {
    const settings = base();
    deps.writes?.take(session.id, call.toolUseId, call.command);
    if (deps.os !== "linux" || deps.linux === undefined || deps.fds === undefined) return settings;
    deps.mounts.attach(session.id, session.scratch);
    const points = await deps.mounts.prepare(session.id);
    if (points.length === 0) return settings;
    const outer: LauncherStage[] = [];
    const mine: FormALink[] = [];
    for (const { computer, point, expect } of points) {
      if (expect === undefined) {
        deps.mounts.commandFailed(session.id, computer, "the live folder's place couldn't be read");
        continue;
      }
      let l: FormALink;
      try {
        l = await (deps.link ?? formALink)({
          mossMount: deps.linux.mossMount, computer, point, expect, fds: deps.fds,
          requests: deps.requests(computer, session.id), writable: () => deps.writable(computer, session.id),
        });
      } catch (err) {
        // The descriptors couldn't be had: this command runs without that mount, and the place says why once.
        deps.mounts.commandFailed(session.id, computer, `the live folder's link couldn't be made (${err instanceof Error ? err.message : String(err)})`);
        continue;
      }
      links.add(l);
      mine.push(l);
      void l.mounted.then((ok) => {
        if (!ok && !endedHere.has(l)) deps.mounts.commandFailed(session.id, computer, l.failure() ?? "the mount launcher could not start");
      });
      void l.closed.then(() => { links.delete(l); });
      outer.push(l.stage);
    }
    if (outer.length === 0) return settings;
    // `fdsOwned`: the runtime owns each stage's descriptors (the link's other end, the token pipe) from here and closes
    // them once, after the spawn or on any refusal; the engine keeps only its own end, so a launcher that dies closes
    // the link and the engine sees it.
    const answer: CommandSandbox = { ...settings, launcher: { outer, bwrap: deps.linux.bwrap, fdsOwned: true } };
    byAnswer.set(answer, mine);
    return answer;
  };
  return {
    sandboxFor,
    /** The runtime's `sandboxForEnded`: the spawn this answer was for is over, so its links end now (a launcher that
     *  never started, or a command refused before it ran, leaves no link waiting). Any other object: nothing. */
    ended(settings: object): void {
      const mine = byAnswer.get(settings);
      if (mine === undefined) return;
      byAnswer.delete(settings);
      // Only a link still open (one the session's end, or its own close, let go already is left alone).
      // A link whose launcher already ended by itself (a refusal) closed with its own reason, said to the place.
      for (const l of mine) if (links.delete(l)) { if (l.failure() === undefined) endedHere.add(l); l.end("the command ended"); }
    },
    /** The session stopped: every command's link still open ends. */
    end(reason: string): void { for (const l of links) { if (l.failure() === undefined) endedHere.add(l); l.end(reason); } links.clear(); },
    /** Open links (tests). */
    get open(): number { return links.size; },
  };
}

/**
 * Whether a bot session's shell gets the per-command sandbox at all (`BotDriverDeps.commandSandbox`), read when its
 * runtime opens. NONE, so the runtime keeps the session's own settings for every command, unless ALL of these hold:
 *   * not macOS: an answer there could add nothing (writes through a live folder need the runtime to re-open a write
 *     inside a plain deny, `allowWriteWithin`, condition 25), and
 *   * this computer's mount support is per command (Linux's launcher), and the launcher's deps are given, and
 *   * the pinned agent runtime keeps the person's own denies under an answer (`PER_COMMAND_RUNTIME_MIN`, 0.0.101): 0.0.98
 *     to 0.0.100 take an answer WHOLE, so it would drop the person's settings-file denies, their permission-rule denies
 *     and the managed policy for that command. Checked HERE, so wiring the deps can't turn it on early.
 * The daemon gives no deps on any OS yet: DORMANT. Nothing here mounts anything on any OS yet.
 */
export function commandSandboxHook(o: { os: Os; support: () => MountSupport; deps?: CommandSandboxDeps; runtime?: string }) {
  const runtime = o.runtime ?? REQUIRED_WINTER_AGENT_SDK;
  return (session: { id: string; scratch: string }, base: () => SandboxSettingsConfig): ReturnType<typeof commandSandboxFor> | undefined => {
    if (!versionAtLeast(runtime, PER_COMMAND_RUNTIME_MIN)) return undefined;
    if (o.os === "macos" || o.deps === undefined || o.deps.linux === undefined) return undefined;
    const s = o.support();
    if (!("scope" in s) || s.scope !== "command") return undefined;
    return commandSandboxFor(o.deps, session, base);
  };
}
