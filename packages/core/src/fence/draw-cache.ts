// The bot's sandbox draw, kept for the rest of the turn it was drawn for.
//
// `botSandboxSettings` is drawn at every turn's start (the driver's host sandbox) and again by each file-tool
// permission check (run-later places, the shell's roots). Its settings inputs hardly change inside a turn, and the draw
// costs tens of milliseconds, so the check reuses the turn start's draw while those inputs are the same.
//
// - The key is every settings input BY VALUE: the fence's policy as the fence gives it now, the level, the grants, the
//   session's own folders, the PATH folders, the two homes, the OS. A change to any of them is a different key, so
//   the very next check draws again; nothing waits on a change event that could be missed.
// - What the draw reads off the disk (the home's listing at accept edits, which paths exist, links, the engines'
//   records) is read at each turn start: `fresh` always draws and keeps its draw. A check (`reuse`) uses the kept draw
//   only while it is the one for the same inputs; it never keeps a draw of its own when the session has none (a
//   check outside any turn start reads the disk as before), and a check whose inputs differ replaces it.
// - Whoever asks gets a copy, so nothing a caller does to its settings reaches the kept draw.
import type { SandboxSettingsConfig } from "@waifucave/clover-agent-sdk";
import type { Level } from "@waifucave/moss-protocol";
import type { SandboxPolicy } from "../contracts/fence";
import { haveEntryRecords, recordedNames } from "../mount/entry-records";
import { liveMounts } from "./live-mounts";
import { botSandboxSettings } from "./sandbox-settings";

const MAX_SESSIONS = 256;

/** A copy of a drawn value that shares nothing with it; undefined when it can't be copied (then it is never kept). */
function copyOf<T>(value: T): T | undefined {
  try { return structuredClone(value); } catch { return undefined; }
}

export interface SandboxDrawOptions<Ctx, Inputs, Drawn> {
  /** The session the draw belongs to. */
  session: (ctx: Ctx) => string;
  /** Every settings input of the draw, as plain data, read now (the fence's policy included). A throw is the draw's: nothing is kept. */
  inputs: (ctx: Ctx) => Inputs;
  /** The draw itself, from those inputs. It reads the disk. */
  draw: (inputs: Inputs) => Drawn;
}

export class SandboxDraws<Ctx, Inputs, Drawn extends object> {
  readonly #o: SandboxDrawOptions<Ctx, Inputs, Drawn>;
  readonly #kept = new Map<string, { key: string; drawn: Drawn }>();
  /** How many times the draw ran (tests, and the one line a measurement prints). */
  draws = 0;

  constructor(o: SandboxDrawOptions<Ctx, Inputs, Drawn>) {
    this.#o = o;
  }

  #run(inputs: Inputs): Drawn {
    this.draws++;
    return this.#o.draw(inputs);
  }

  #keep(session: string, key: string, drawn: Drawn): Drawn {
    const own = copyOf(drawn);
    if (own === undefined) { this.#kept.delete(session); return drawn; }
    this.#kept.delete(session);
    this.#kept.set(session, { key, drawn: own });
    while (this.#kept.size > MAX_SESSIONS) this.#kept.delete(this.#kept.keys().next().value!);
    return drawn;
  }

  /** The draw at a turn's start: always from the disk as it is now, and kept for the checks of the turn. */
  fresh(ctx: Ctx): Drawn {
    const inputs = this.#o.inputs(ctx);
    return this.#keep(this.#o.session(ctx), JSON.stringify(inputs), this.#run(inputs));
  }

  /** The draw a permission check needs: the kept one while every input is the same, else a new draw (kept in its place
   *  when the session had one). A session with no kept draw is drawn at each call, as before. */
  reuse(ctx: Ctx): Drawn {
    const inputs = this.#o.inputs(ctx);
    const session = this.#o.session(ctx);
    const kept = this.#kept.get(session);
    if (kept === undefined) return this.#run(inputs);
    const key = JSON.stringify(inputs);
    if (kept.key === key) {
      const own = copyOf(kept.drawn);
      if (own !== undefined) return own;
    }
    return this.#keep(session, key, this.#run(inputs));
  }

  /** A draw with nothing kept or reused: every other caller, as before. */
  uncached(ctx: Ctx): Drawn {
    return this.#run(this.#o.inputs(ctx));
  }

  /** Forgets a session's kept draw (the session ended). */
  drop(session: string): void {
    this.#kept.delete(session);
  }
}

/** What a bot session's sandbox draw reads of the session (`BotSessionContext`'s part of it). */
export interface DrawnSession {
  sessionId: string;
  botId: string;
  caller: unknown;
  paths: { scratch: string; root: string };
}

/** The bot's sandbox draws (`botSandboxSettings`) with the settings inputs read by value, as the daemon builds them. */
export function botSandboxDraws<Ctx extends DrawnSession>(d: {
  fence: { mossHome: string; home: string; forCaller(caller: never): { policy(): SandboxPolicy } };
  /** The session's level now. */
  levelOf: (ctx: Ctx) => Level | undefined;
  /** What the session's shell was granted beyond its level's roots, at that level. */
  grantedWrite: (ctx: Ctx, level: Level | undefined) => readonly string[];
  /** The user's PATH folders and tool homes as the draw reads them. */
  pathFolders: () => readonly string[];
  windows: boolean;
}): SandboxDraws<Ctx, BotDrawInputs, SandboxSettingsConfig> {
  return new SandboxDraws<Ctx, BotDrawInputs, SandboxSettingsConfig>({
    session: (ctx) => ctx.sessionId,
    inputs: (ctx) => {
      const policy = d.fence.forCaller(ctx.caller as never).policy();
      const level = d.levelOf(ctx);
      return {
        policy,
        // What the draw reads from this engine's memory without it passing through the policy or the options: the live
        // mounts (a mount made or gone changes what the repository scan may enter) and, once the engine has set them, its
        // records of the bots and sessions whose folders the settings name (Linux draws them from the records, never a listing).
        engine: { mounts: liveMounts.revision, ...(haveEntryRecords() ? { records: recordedNames() } : {}) },
        o: {
          mossHome: d.fence.mossHome, userHome: d.fence.home, level,
          ...(d.windows ? { windows: true } : {}),
          grantedWrite: d.grantedWrite(ctx, level), ownFolders: [ctx.paths.scratch, ctx.paths.root],
          pathFolders: d.pathFolders(),
        },
      };
    },
    draw: (i) => botSandboxSettings(i.policy, i.o),
  });
}

/** Every settings input of a bot's sandbox draw, by value (the key of the kept draw). */
export interface BotDrawInputs {
  policy: SandboxPolicy;
  engine: { mounts: number; records?: { bots: string[]; sessions: string[] } };
  o: Parameters<typeof botSandboxSettings>[1];
}
