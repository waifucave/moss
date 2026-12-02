// The bot's shell on a Mac gets its own socket disk (the per-command `sandboxFor`, merged by the runtime with the person's and the policy's floor): the settings the session has,
// plus the disk's root as the one place its commands may keep Unix sockets (`unixSocketRoots`) and write. `unixSocketRootsAllowMovesIn` is never set. When the disk can't be had (switch
// off, a session without a GUI, too long a path, past the budget) the command gets the session's settings as they are: a command that then needs socket files fails inside the sandbox and
// goes to the existing approval card, and the bot is told once, in plain words, why it has no disk.
import type { SandboxSettingsConfig } from "@waifucave/clover-agent-sdk";
import type { SocketDisks } from "./disks";

export interface SocketDiskSession { id: string; scratch: string; bot?: string; /** Stops the bot's running commands (the turn's own interrupt). */ stop?: () => void }

export function socketDiskCommandSandbox(o: { disks: SocketDisks; tell?: (bot: string, sentence: string) => void }) {
  const told = new Set<string>();
  return (session: SocketDiskSession, base: () => SandboxSettingsConfig) => {
    const bot = session.bot;
    if (bot === undefined) return undefined;
    const ends = new Set<() => void>();
    const sandboxFor = async (): Promise<SandboxSettingsConfig & { unixSocketRoots?: string[] }> => {
      const settings = base();
      const got = await o.disks.ensure(bot);
      if (!got.ok) {
        if (!told.has(bot)) { told.add(bot); o.tell?.(bot, `You have no private socket disk right now (${got.reason}); a command that needs socket files will ask the person to run it outside the sandbox.`); }
        return settings;
      }
      told.delete(bot);
      ends.add(o.disks.use(bot, session.stop ?? (() => undefined)));
      const write = settings.filesystem?.allowWrite ?? [];
      return { ...settings, filesystem: { ...(settings.filesystem ?? {}), allowWrite: [...write, got.root] }, unixSocketRoots: [got.root] };
    };
    return { sandboxFor: sandboxFor as never, end(): void { for (const e of ends) e(); ends.clear(); } };
  };
}
