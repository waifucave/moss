// The line that tells a model which of the person's devices a message came from (`[Sent from Alpha (phone)]`), so it
// can answer short on a phone and read "here" as that device. It is added to the model's INPUT only (the bot's
// `formatTurnInput`, a coding agent's `promptOf`), never to the system prompt and never to the stored text.
//
// It is said on the first message, when the device (or its name, after a rename) differs from the last one told, and
// on the first message after a compaction (the compacted conversation no longer holds the earlier line). What was told
// last is read from the session's own records (the previous user message's device, and whether a compaction ended
// since) plus a small in-memory note of the name told; nothing new is stored.
import type { SessionRecord, TurnInput } from "../contracts/session-host";

/** How a device kind reads in the line. */
const KIND_WORD: Readonly<Record<string, string>> = { desktop: "computer", server: "server", cloud: "cloud computer", phone: "phone", browser: "browser" };

/** The device's name and kind as the registry has them. */
export interface DeviceNameKind { name: string; kind: string; /** Its environment_id: two phones may have one name. */ id?: string }

/** A name is one short line of plain text: no control characters, no brackets that would end the line early. */
function plain(name: string): string {
  return name.replace(/[\p{Cc}\p{Cf}\u2028\u2029\[\]]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60).toWellFormed();
}

/** The line itself. */
export function deviceLineText(d: DeviceNameKind): string {
  return `[Sent from ${plain(d.name)} (${KIND_WORD[d.kind] ?? "device"}${d.id === undefined ? "" : `, ${d.id}`})]`;
}

/** Whether a record is a compaction's end. */
function compactionEnded(r: SessionRecord): boolean {
  return r.type === "driver" && r.event.type === "compaction" && r.event["phase"] === "ended";
}

export interface DeviceLineDeps {
  /** A session's records, oldest first (the host's `history`). */
  history(sessionId: string, opts?: { afterSeq?: number }): SessionRecord[];
  /** A device's name and kind; undefined for one this computer doesn't know (no line then). */
  device(deviceId: string): DeviceNameKind | undefined;
}

export class DeviceLineTold {
  readonly #d: DeviceLineDeps;
  /** What was told last in each session in this run: the device, the name said, and the last record seen then. */
  readonly #told = new Map<string, { device: string; name: string; seq: number }>();

  constructor(deps: DeviceLineDeps) {
    this.#d = deps;
  }

  /** The line for a user's input, when it is due; undefined when not (any other input, an unknown device, nothing due). */
  lineFor(sessionId: string, input: TurnInput): string | undefined {
    if (input.from !== "user") return undefined;
    const dev = this.#d.device(input.device);
    if (dev === undefined) return undefined;
    let records: SessionRecord[];
    try {
      records = this.#d.history(sessionId);
    } catch {
      return undefined;
    }
    const last = records.length === 0 ? -1 : records[records.length - 1]!.seq;
    const name = plain(dev.name);
    const known = this.#told.get(sessionId);
    let due: boolean;
    if (known !== undefined) {
      due = known.device !== input.device || known.name !== name || records.some((r) => r.seq > known.seq && compactionEnded(r));
    } else {
      // Not told in this run: read it from the records. The previous user message of the session (not this one) decides:
      // none means this is the first; another device means a switch; a compaction since means the line is gone.
      let prev = -1;
      for (let i = records.length - 1; i >= 0; i--) {
        const r = records[i]!;
        if (r.type !== "input" || r.input.from !== "user" || r.input.clientMessageId === input.clientMessageId) continue;
        prev = i;
        break;
      }
      if (prev < 0) due = true;
      else {
        const p = records[prev]!;
        due = (p as { input: { device: string } }).input.device !== input.device || records.slice(prev + 1).some(compactionEnded);
      }
    }
    this.#told.set(sessionId, { device: input.device, name, seq: last });
    return due ? deviceLineText(dev) : undefined;
  }

  /** The session ended or was removed: its note goes. */
  forget(sessionId: string): void {
    this.#told.delete(sessionId);
  }
}
