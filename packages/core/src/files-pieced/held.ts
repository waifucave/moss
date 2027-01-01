// A step that puts a person's file in its place (the rename over it, the open that writes it, its removal) on Windows, where any program that
// has the file open at that moment makes it fail: a virus scanner, the search index, a git that reads the folder, and MOSS's own reads too,
// however they share it. Windows answers EPERM, EACCES or EBUSY for that, and for a file that may not be written at all.
//
// * The two are told apart by asking to open the file for writing: a file that may not be written says so at once, and the step isn't tried
//   again. Every other refusal is waited out with `renameRetryDelays`' waits (5.6 s in all, doubling from 25 ms).
// * Before each further try `again` runs: the file must still be the one the write was made for, and the person's to write.
// * Still refused at the end it is an `InUse`, which says whose: another program's (named when Windows names it) or MOSS's own. When nothing
//   says that the file is open anywhere, the system's own refusal stands.
// * Nothing is ever copied over the file instead: a stop part way would leave it half written.
import { open, rename } from "node:fs/promises";
import { ContractError } from "../contracts/common";
import { isTransientRenameError, renameRetryDelays } from "../platform/rename-retry";
import { holdersOf, holdersText, type FileHolder } from "../tree/holders-of";

export interface HeldIo {
  platform: NodeJS.Platform;
  /** The waits between the tries, in ms. */
  waits: readonly number[];
  rename(from: string, to: string): Promise<void>;
  /** Opens `path` for writing and closes it, changing nothing; rejects with the system's error. */
  look(path: string): Promise<void>;
  /** The programs that have `path` open; null when the system doesn't say. */
  holders(path: string): FileHolder[] | null;
  pause(ms: number): Promise<unknown>;
  log(line: string): void;
}

/** The system's own. A test gives its own in place of any of them. */
export const heldIo: HeldIo = {
  platform: process.platform,
  waits: renameRetryDelays("win32"),
  rename,
  look: async (path) => { await (await open(path, "r+")).close(); },
  holders: holdersOf,
  pause: (ms) => Bun.sleep(ms),
  log: (line) => console.error(line),
};

/** The file stayed open for the whole wait. `programs` has every other program Windows named (none: it named nobody); `own`: MOSS alone has it open. */
export class InUse extends Error {
  /** `errno`: what the system answered. (Not `code`: this is no system's error any more, and nothing tries the step again for it.) */
  constructor(readonly errno: string, readonly programs: readonly FileHolder[], readonly own: boolean, cause: unknown) {
    super(`the file is open (${errno}): ${own ? "this engine" : holdersText(programs)}`, { cause });
    this.name = "InUse";
  }
}

const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException | undefined)?.code ?? "";

export interface HeldStep {
  /** What the step does, for the engine log: "picked file: replacing". */
  doing: string;
  /** The other file of the step, asked about too: the new file a rename moves. */
  from?: string;
  /** Runs before each further try; what it throws ends the wait. */
  again?: () => unknown;
  io?: Partial<HeldIo>;
}

export async function whileHeld<T>(path: string, step: () => Promise<T>, o: HeldStep): Promise<T> {
  const io: HeldIo = { ...heldIo, ...o.io };
  const who = (): FileHolder[] => {
    for (const p of o.from === undefined ? [path] : [path, o.from]) {
      const found = io.holders(p);
      if (found !== null && found.length > 0) return found;
    }
    return [];
  };
  for (let i = 0; ; i++) {
    try {
      return await step();
    } catch (e) {
      if (io.platform !== "win32" || !isTransientRenameError(e)) throw e;
      // EBUSY: open elsewhere. EPERM and EACCES: not this account's to write, or marked read-only. Opened: what refused was a hold.
      const ask = async (p: string) => codeOf(await io.look(p).then(() => undefined, (r: unknown) => r));
      let seen = await ask(path);
      // Not there yet: nobody has it open, so it is the new file beside it, or the folder takes no file.
      if (seen === "ENOENT") seen = o.from === undefined ? "EPERM" : await ask(o.from);
      if (seen === "EPERM" || seen === "EACCES") {
        io.log(`${o.doing} ${path} was refused (${codeOf(e)}): it may not be written there; not tried again`);
        throw e;
      }
      const last = i >= io.waits.length;
      if (i === 0 || last) {
        const found = who();
        const text = `${holdersText(found)}${found.some((h) => h.pid === process.pid) ? " (this engine among them)" : ""}`;
        // The first refusal leaves a line too, so a step that a further try then got through still shows in the engine log.
        io.log(last
          ? `${o.doing} ${path} was refused (${codeOf(e)}) after ${i} retries; held by ${text}`
          : `${o.doing} ${path} was refused (${codeOf(e)}) at the first try; trying again ${io.waits.length} times; held by ${text}`);
        if (last) {
          const others = found.filter((h) => h.pid !== process.pid);
          if (found.length > 0 || seen === "EBUSY" || codeOf(e) === "EBUSY") throw new InUse(codeOf(e), others, found.length > 0 && others.length === 0, e);
          throw e;
        }
      }
      await io.pause(io.waits[i]!);
      await o.again?.();
    }
  }
}

/** An `InUse` in the person's words, for the file `name` on `computer`; any other error as it is. */
export function inUseSaid(e: unknown, name: string, computer: string): unknown {
  if (!(e instanceof InUse)) return e;
  const detail = { reason: "in-use", computer, errno: e.errno };
  if (e.own) return new ContractError("refused", `${name} is still being read by MOSS on ${computer}, so it wasn't saved. Save again in a moment.`, detail);
  const by = [...new Set(e.programs.map((h) => h.name ?? h.text))].join(", ");
  return new ContractError("refused", by === ""
    ? `${name} is open in another program on ${computer}, so it wasn't saved. Close it there and save again.`
    : `${name} is open in another program on ${computer} (${by}), so it wasn't saved. Close it there and save again.`, detail);
}
