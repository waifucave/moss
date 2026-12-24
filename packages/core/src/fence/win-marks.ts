// What MOSS's processes on one Windows computer tell each other while the sandbox is set up again: both apps' engines, and the elevated step.
// A mark is a named Windows object: it is there for as long as a process holds it, and Windows takes it away when the last holder ends, however
// it ends. No file, nothing kept. The person's own processes may hold and see one; an administrator's may see it (the elevated step can run as
// another administrator). A mark another account made can't be opened by these, so it says nothing.
import { ffiLib, ffiPtr } from "../platform/ffi";

/** `commands`: sandboxed commands run. `repair`: the sandbox is being set up again, new commands wait. The rest: one press's gate (`elevatedGate`). */
export type MarkName = "commands" | "repair" | `${"here" | "wait" | "go"}-${string}`;
export interface SandboxMarks {
  /** Holds the mark until `release`; null when Windows wouldn't make it. */
  hold(name: MarkName): { release(): void } | null;
  /** Whether any process holds it now. */
  there(name: MarkName): boolean;
}

const SYNCHRONIZE = 0x0010_0000;
/** What Windows reads by its address in the call under way: held here, so the collector leaves it until the next one. */
let lent: unknown;
const wide = (s: string) => Buffer.from(`${s}\0`, "utf16le");

export function markSddl(ownerSid: string): string {
  return `D:P(A;;GA;;;SY)(A;;GA;;;${ownerSid})(A;;0x100000;;;BA)`;
}

/** The marks of one person's sandbox; undefined anywhere but Windows. */
export function windowsMarks(ownerSid: string | null): SandboxMarks | undefined {
  if (process.platform !== "win32" || ownerSid === null || !/^S-1-[0-9-]+$/.test(ownerSid)) return undefined;
  const k = ffiLib("win-marks-k32", "kernel32.dll", {
    CreateMutexW: { args: ["ptr", "i32", "ptr"], returns: "u64" },
    OpenMutexW: { args: ["u32", "i32", "ptr"], returns: "u64" },
    CloseHandle: { args: ["u64"], returns: "i32" },
    LocalFree: { args: ["u64"], returns: "u64" },
  });
  const a = ffiLib("win-marks-adv", "advapi32.dll", {
    ConvertStringSecurityDescriptorToSecurityDescriptorW: { args: ["ptr", "u32", "ptr", "ptr"], returns: "i32" },
  });
  if (!k || !a) return undefined;
  // `Global`: an engine started as a task runs in another Windows session than the apps.
  const nameOf = (name: MarkName) => wide(`Global\\MOSS-sandbox-${ownerSid}-${name}`);
  return {
    hold(name) {
      const sd = new BigUint64Array(1), sddl = wide(markSddl(ownerSid)), called = nameOf(name);
      lent = [sd, sddl, called];
      if ((a.ConvertStringSecurityDescriptorToSecurityDescriptorW!(ffiPtr(sddl), 1, ffiPtr(sd), null) as number) === 0) return null;
      let h: bigint;
      try {
        const attributes = new BigUint64Array([24n, sd[0]!, 0n]); // SECURITY_ATTRIBUTES: its length, the descriptor, not inherited
        lent = [attributes, called];
        h = BigInt(k.CreateMutexW!(ffiPtr(attributes), 0, ffiPtr(called)) as bigint | number);
      } finally { k.LocalFree!(sd[0]!); }
      if (h === 0n) return null;
      let held = true;
      return { release: () => { if (held) { held = false; k.CloseHandle!(h); } } };
    },
    there(name) {
      const called = nameOf(name);
      lent = called;
      const h = BigInt(k.OpenMutexW!(SYNCHRONIZE, 0, ffiPtr(called)) as bigint | number);
      if (h === 0n) return false;
      k.CloseHandle!(h);
      return true;
    },
  };
}

/** Between a press and its elevated step: the step says it has started (Windows' prompt was answered with a yes), then changes nothing until the
 *  engine says go. The engine holds bots' commands back only from the first to the end. */
export interface ElevatedGate {
  readonly token: string;
  /** The elevated step has started. */
  here(): boolean;
  /** Go on, or end without doing anything. */
  answer(go: boolean): void;
  end(): void;
}

/** Undefined when the marks can't be made: the press then goes on without a gate. */
export function elevatedGate(marks: SandboxMarks | undefined, token: string): ElevatedGate | undefined {
  const wait = marks?.hold(`wait-${token}`) ?? null;
  if (marks === undefined || wait === null) return undefined;
  let go: { release(): void } | null = null;
  return {
    token,
    here: () => marks.there(`here-${token}`),
    answer: (yes) => { if (yes) go = marks.hold(`go-${token}`) ?? marks.hold(`go-${token}`); wait.release(); },
    end: () => { wait.release(); go?.release(); },
  };
}

/** The elevated step's side: true once the engine said go; false when it said no, ended, or said nothing for `maxMs`. An app that
 *  isn't seen at one look is looked for again for `sureMs`: a Repair the person allowed doesn't end on a single look. */
export async function waitAtGate(marks: SandboxMarks | undefined, token: string, o: { maxMs?: number; pollMs?: number; sureMs?: number } = {}): Promise<boolean> {
  const here = marks?.hold(`here-${token}`) ?? null;
  if (marks === undefined || here === null) return false;
  try {
    let missed: number | undefined;
    for (const until = Date.now() + (o.maxMs ?? 15 * 60_000); Date.now() < until; await Bun.sleep(o.pollMs ?? 100)) {
      if (marks.there(`go-${token}`)) return true;
      if (marks.there(`wait-${token}`)) { missed = undefined; continue; }
      missed ??= Date.now();
      if (Date.now() - missed >= (o.sureMs ?? 3_000)) return false;
    }
    return false;
  } finally { here.release(); }
}
