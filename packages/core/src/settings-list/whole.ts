// The whole settings list of another of the person's environments, where its record on the stream doesn't hold all of it (G1).
//
// * **Asked there** (`settings.list`, by the one door, as the cards are: approvals/cards-there.ts) when its settings are read here and it can be reached.
//   The record's copy answers meanwhile, so nobody waits for it; what was asked stands in the copy's place once it is in, and `settings_changed` says so.
// * **All of it** (`whole`): one from before that word answers with the 512 entries it always did, and its line says that some are missing.
// * **Kept in memory alone**, and only while the link is up. Away, older, or with no answer in time: the copy, with its line.
// * **A change there** is told once to each environment that asked since the last one (`list.changed`): what is open here reads the list again, and that asks.
import { SETTINGS_WHOLE_MAX, SettingsEntry, type SettingsRecordEntry } from "@waifucave/moss-protocol";
import { z } from "zod";

/** The row of a list that isn't all of it. */
export const PARTIAL_ID = "settings.partial";
/** That row, as what is sent to another environment has it (`remote`), or this one's own list. */
export function limited(remote: boolean): SettingsRecordEntry {
  return {
    id: PARTIAL_ID, section: "account", apps: ["moss", "moss-code"], kind: "state",
    title: "Settings list", belongs: "computer", rule: "no",
    value: remote ? "Some settings are missing from this copy. Open Settings on the environment itself." : "This list is too long to show every setting.",
  };
}
/** What an environment says to those that asked for its list when something in it changed. */
export const SettingsChangedThere = z.object({ type: z.literal("settings_changed") });

/** How long an answer is waited for, and how long a reader waits for it: one that reads once, and one that has an earlier answer to show. */
const ASK_MS = 30_000, ONCE_MS = 5_000, AGAIN_MS = 150;
/** After an answer that didn't come, a reader that reads once doesn't wait again for this long. */
const UNANSWERED_MS = 30_000;

const Answer = z.object({ computers: z.array(z.object({ device: z.string(), asOf: z.number().optional(), entries: z.array(z.unknown()) })).max(64) });
const KNOWN = new Set<unknown>(["yes", "confirm", "here", "no"]);

/** Whether a record holds its environment's whole list. One too long leaves out every help first, then entries, which it says. */
export const holdsAll = (record: readonly SettingsRecordEntry[]): boolean => record.some((e) => e.help !== undefined) && !record.some((e) => e.id === PARTIAL_ID);

interface Whole {
  entries?: SettingsEntry[];
  /** How large they are as they are sent on. */
  bytes: number;
  asOf?: number;
  /** Nothing changed there since it was asked. */
  current: boolean;
  /** How often something did. */
  moved: number;
  asking?: Promise<void>;
  /** Its MOSS knows no such question: not asked again on this link. */
  older?: true;
  failed?: string;
  /** When a reader last waited for nothing. */
  unanswered?: number;
}

/** An environment: its name here, and the one its link knows it by. */
interface There { name: string; linkName: string; device: string }

export interface WholeListsOptions {
  /** The person's own call on `computer` (`KeptThere.carry`); undefined while it can't be made yet. */
  carry?(computer: string, method: string, params: Record<string, unknown>, older: () => Promise<unknown>): Promise<unknown> | undefined;
  /** What is shown of `computer` changed. */
  changed(computer: string, ids: string[]): void;
  log?(line: string): void;
  askMs?: number;
  onceMs?: number;
  now?(): number;
}

/** An entry as it is compared: when it was published is no change of it. */
const text = ({ asOf: _asOf, ...e }: SettingsEntry): string => JSON.stringify(e);

function differing(before: readonly SettingsEntry[], after: readonly SettingsEntry[]): string[] {
  const was = new Map(before.map((e) => [e.id, text(e)])), ids = after.filter((e) => was.get(e.id) !== text(e)).map((e) => e.id);
  const now = new Set(after.map((e) => e.id));
  return [...ids, ...[...was.keys()].filter((id) => !now.has(id))];
}

/** The entries of its own that `device` answered, in their order. One this MOSS can't read (a newer one's) is left out, never the list. */
function entriesOf(said: unknown, device: string): { entries: SettingsEntry[]; asOf?: number } | undefined {
  const own = Answer.safeParse(said).data?.computers.find((c) => c.device === device);
  if (own === undefined) return undefined;
  const entries = own.entries.flatMap((raw) => {
    const change = (raw as { change?: unknown } | null)?.change;
    // (A rule this one doesn't know is changed only there, as in a record.)
    const p = SettingsEntry.safeParse(typeof change === "string" && !KNOWN.has(change) ? { ...(raw as object), change: "here" } : raw);
    return p.success ? [p.data] : [];
  });
  // (A later version's may be longer than an answer here holds: what is left out is said.)
  if (entries.length > SETTINGS_WHOLE_MAX) {
    const { rule: _rule, ...line } = limited(true);
    entries.splice(0, entries.length, { ...line, change: "no", asOf: own.asOf ?? 0 }, ...entries.filter((e) => e.id !== PARTIAL_ID).slice(0, SETTINGS_WHOLE_MAX - 1));
  }
  return { entries, ...(own.asOf === undefined ? {} : { asOf: own.asOf }) };
}

/** Waits for it, and no longer than this. */
const within = async (done: Promise<unknown>, ms: number): Promise<void> => {
  let late: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([done, new Promise<void>((go) => { late = setTimeout(go, ms); })]); } finally { clearTimeout(late); }
};

export class WholeLists {
  readonly #of = new Map<string, Whole>();
  constructor(private readonly o: WholeListsOptions) {}

  /** The list of an environment that can be reached now, or undefined where the copy is what there is. `copy`: what is shown of it otherwise.
   *  `once`: the reader doesn't hear a change (the terminal, a tool), so it waits a while for the answer. */
  async read(c: There, copy: readonly SettingsEntry[], once: boolean): Promise<{ entries: SettingsEntry[]; bytes: number; asOf?: number } | undefined> {
    let w = this.#of.get(c.device);
    if (w === undefined) this.#of.set(c.device, w = { bytes: 0, current: false, moved: 0 });
    if (!w.current && w.older !== true) {
      const mine = w;
      const asking = w.asking ??= this.#ask(c, mine, copy).finally(() => { delete mine.asking; });
      const now = this.o.now ?? Date.now;
      if (once && !(w.unanswered !== undefined && now() - w.unanswered < UNANSWERED_MS)) {
        await within(asking, this.o.onceMs ?? ONCE_MS);
        if (w.asking !== undefined || w.failed !== undefined) w.unanswered = now();
      } else if (w.entries !== undefined) await within(asking, AGAIN_MS);
    }
    return w.entries === undefined ? undefined : { entries: w.entries, bytes: w.bytes, ...(w.asOf === undefined ? {} : { asOf: w.asOf }) };
  }

  async #ask(c: There, w: Whole, copy: readonly SettingsEntry[]): Promise<void> {
    const { moved } = w;
    let got: ReturnType<typeof entriesOf>, late: ReturnType<typeof setTimeout> | undefined, failed: string | undefined;
    try {
      const said = await Promise.race([
        this.o.carry?.(c.linkName, "settings.list", { computer: c.linkName, whole: true }, async () => { w.older = true; return undefined; }),
        new Promise<never>((_done, no) => { late = setTimeout(() => no(new Error("no answer in time")), this.o.askMs ?? ASK_MS); }),
      ]);
      got = entriesOf(said, c.device);
    } catch (err) {
      failed = err instanceof Error ? err.message.slice(0, 200) : "?";
    } finally { clearTimeout(late); }
    if (failed !== undefined && failed !== w.failed) this.o.log?.(`[settings list] ${c.name}'s own list didn't come: ${failed}`);
    if (failed === undefined) { delete w.failed; delete w.unanswered; } else w.failed = failed;
    // (The link went meanwhile: what comes up again is asked anew.)
    if (this.#of.get(c.device) !== w) return;
    const ids = differing(w.entries ?? copy, got?.entries ?? copy);
    w.current = got !== undefined && w.moved === moved;
    if (got === undefined) { delete w.entries; delete w.asOf; } else { w.entries = got.entries; w.bytes = Buffer.byteLength(JSON.stringify(got.entries)); if (got.asOf === undefined) delete w.asOf; else w.asOf = got.asOf; }
    if (ids.length > 0 || (got !== undefined && !w.current)) this.o.changed(c.name, ids);
  }

  /** Something changed there: what is held of it is asked again at the next look. Whether anything is. */
  moved(device: string): boolean {
    const w = this.#of.get(device);
    if (w === undefined) return false;
    w.moved++;
    delete w.unanswered;
    w.current = false;
    return w.entries !== undefined || w.asking !== undefined;
  }

  /** It can't be reached, its record holds everything, or it is out: nothing is held of it. Whether its list was shown. */
  drop(device: string): boolean {
    const shown = this.#of.get(device)?.entries !== undefined;
    this.#of.delete(device);
    return shown;
  }
}
