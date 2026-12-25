// What makes an entry of the device list count (devices/registry.ts): this engine's own mark on it.
//
// `devices/registry.json` is a plain file. A device gets into it by a pairing the person confirmed, by the group's signed word or by their account, and the engine
// then seals the entry: a signature of this device's own link key over what decides what the device may do here (its key, its kind, its app, the keys it answers
// cards with). An entry without a good seal is in no list and no link of it is let in; Devices shows it apart. Each entry has a seal of its own, so an odd one
// never shuts out another. Names and dates aren't in it.
//
// The link key lives in the system's key store and is read before the list is, so a list that can be read can be judged. The store also holds the word that the
// list was sealed once: the first start of an engine that seals takes the list as it is, and no later one does.
import type { DeviceRecord } from "../contracts/device-registry";
import type { SecretRef, SecretStore } from "../contracts/secret-store";
import { fromBase64, toBase64 } from "../identity/bytes";
import type { DeviceKey } from "../identity/device-key";
import { verifyEd25519 } from "../identity/keys";
import { encode } from "../links/codec";

export const LIST_SEALED_REF: SecretRef = { owner: { kind: "device" }, name: "device:list-sealed" };

type AnswerKey = { publicKey: string; held: string; alg?: string };
const keyParts = (k: AnswerKey | undefined): unknown => (k === undefined ? null : [k.publicKey, k.held, k.alg ?? "ed25519"]);

/** What an entry's seal covers, for the device `self` whose list it is. */
function entryBytes(self: string, d: DeviceRecord): Uint8Array {
  const by = Object.entries((d.answerKeys ?? {}) as Record<string, AnswerKey | undefined>).filter(([, k]) => k !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
  return encode(["moss/device-entry/1", self, d.id, d.publicKey, d.kind, d.runsCore, d.app ?? null, d.phoneParent ?? null, d.addedBy, keyParts(d.answerKey as AnswerKey | undefined), by.map(([p, k]) => [p, keyParts(k)])]);
}

export class DeviceListSeal {
  readonly #key: DeviceKey;
  readonly #store: Pick<SecretStore, "get" | "set">;
  readonly #made = new Map<string, { of: string; seal: string }>();

  constructor(key: DeviceKey, store: Pick<SecretStore, "get" | "set">) {
    this.#key = key;
    this.#store = store;
  }

  /** The entry's seal; made once for what it says. */
  of(d: DeviceRecord): string {
    const bytes = entryBytes(this.#key.id, d), of = toBase64(bytes), had = this.#made.get(d.id);
    if (had?.of === of) return had.seal;
    const seal = toBase64(this.#key.sign(bytes));
    this.#made.set(d.id, { of, seal });
    return seal;
  }

  holds(d: DeviceRecord, seal: unknown): boolean {
    const sig = typeof seal === "string" ? fromBase64(seal) : null;
    if (sig === null) return false;
    try { return verifyEd25519(this.#key.publicKey, entryBytes(this.#key.id, d), sig); } catch { return false; }
  }

  /** Whether the list was sealed by an earlier start. Rejects when the store gives no answer. */
  async begun(): Promise<boolean> { return (await this.#store.get(LIST_SEALED_REF)) !== null; }
  async begin(): Promise<void> { await this.#store.set(LIST_SEALED_REF, "1", { synced: false }); }
}
