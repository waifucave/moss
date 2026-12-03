// The bot's shell on a Mac gets its own socket disk (the per-command `sandboxFor`, merged by the runtime with the person's and the policy's floor): the settings the session has,
// plus the disk's root as the one place its commands may keep Unix sockets (`unixSocketRoots`) and write. `unixSocketRootsAllowMovesIn` is never set.
// The disk is made in the BACKGROUND when the bot's session opens (`SocketDisks.begin`); no command waits for it. A command that runs before it is attached, or when it can't be had (switch
// off, a session without a GUI, too long a path, past the budget) gets the session's settings as they are: a command that then needs socket files fails inside the sandbox (the answer is the session's settings, in which `allowUnsandboxedCommands` is forced off, so the
// per-command answer never leads to an approval card; the card comes only from the model's own override, which does not ask this hook), and the bot is told once, in plain words, only when the disk was REFUSED (a disk that is merely not attached yet says nothing: the next command has it).
import type { SandboxSettingsConfig } from "@waifucave/clover-agent-sdk";
import { socketsFolder } from "./paths";
import type { SocketDisks } from "./disks";

export interface SocketDiskSession { id: string; scratch: string; bot?: string; /** Stops the bot's running commands (the turn's own interrupt). */ stop?: () => void }

export function socketDiskCommandSandbox(o: { disks: SocketDisks; home: string; tell?: (bot: string, sentence: string) => void; log?: (line: string) => void }) {
  const told = new Set<string>();
  const sockets = socketsFolder(o.home);
  return (session: SocketDiskSession, base: () => SandboxSettingsConfig) => {
    const bot = session.bot;
    if (bot === undefined) return undefined;
    o.disks.begin(bot);
    const ends = new Set<() => void>();
    // Each answer's watch ends with its own spawn (the runtime's `sandboxForEnded` hands back that very answer), so a long session's list never grows; `end()` ends what is left.
    const byAnswer = new Map<object, () => void>();
    // THE FALLBACK (the disk never costs a bot its command): `settings` is the session's own settings, exactly what a command gets with the feature off. Every path below that has no usable disk returns it
    // as it is: no disk yet (still being made or attached, nothing waits for it), a refused one (no space, a slow or failing `hdiutil`, past the time limit: one plain line to the log and one to the bot), a disk
    // that went away, or anything in this function that throws.
    // A bot's own conversation carries `allowUnsandboxedCommands: true` (its outside-the-sandbox card) and may name excluded commands: a command that uses either runs outside the sandbox and never asks this hook,
    // and the runtime REFUSES a per-command answer that carries them. So the answer is the session's settings without those two, for the commands that do run in the sandbox.
    const sandboxFor = async (): Promise<SandboxSettingsConfig & { unixSocketRoots?: string[] }> => {
      const { allowUnsandboxedCommands: _a, excludedCommands: _e, ...settings } = base() as SandboxSettingsConfig & { allowUnsandboxedCommands?: boolean; excludedCommands?: string[] };
      try { return answerWithDisk(settings); } catch (err) { o.log?.(`socket-disk: ${bot}: the command runs without the disk (${err instanceof Error ? err.message : String(err)})`); return settings; }
    };
    const answerWithDisk = (settings: SandboxSettingsConfig): SandboxSettingsConfig & { unixSocketRoots?: string[] } => {
      let root = o.disks.rootOf(bot);
      if (root === undefined) {
        const why = o.disks.refusal(bot);
        if (why !== undefined) {
          if (!told.has(bot)) { told.add(bot); o.log?.(`socket-disk: ${bot}: the commands run without the disk (${why})`); o.tell?.(bot, `You have no private socket disk right now (${why}); a command that needs socket files will fail inside the sandbox until it has one.`); }
        } else if (!o.disks.pending(bot)) { o.disks.begin(bot); } // it went away under a command: made again, for the next one
        return settings;
      }
      told.delete(bot);
      const endUse = o.disks.use(bot, session.stop ?? (() => undefined));
      ends.add(endUse);
      const write = settings.filesystem?.allowWrite ?? [];
      // The folder the disks' mount points sit in is one of the MOSS home's entries the fence denies by name once it exists, and a write root inside a denied folder is closed unless the host names that
      // folder in `allowWriteWithin`; the runtime refuses the command if it names one its own `denyWrite` does not hold, so it is named only when the settings deny it.
      const denied = (settings.filesystem?.denyWrite ?? []).includes(sockets);
      const within = settings.filesystem?.allowWriteWithin ?? [];
      // Everything the session has stays (the answer is the session's settings whole: the runtime takes an answer's launcher and socket roots as the answer's own, and merges the person's denies over it); only these three change.
      const answer = { ...settings, filesystem: { ...(settings.filesystem ?? {}), allowWrite: [...write, root], ...(denied ? { allowWriteWithin: [...new Set([...within, sockets])] } : {}) }, unixSocketRoots: [root] };
      byAnswer.set(answer, () => { endUse(); ends.delete(endUse); });
      return answer;
    };
    return {
      sandboxFor: sandboxFor as never,
      ended(answer: object): void { const e = byAnswer.get(answer); if (e !== undefined) { byAnswer.delete(answer); e(); } },
      end(): void { for (const e of ends) e(); ends.clear(); byAnswer.clear(); },
    };
  };
}
