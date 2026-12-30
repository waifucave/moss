// Lane D's relay of a user's message to the computer that runs the bot (`peer.session.send`, review N3; D's ask for
// H-M1), over the link, and what makes its signature checkable there: each computer tells its peers its own name and
// answer key, signed with its link key, whenever a link comes up and whenever they change (`DEVICE_UPDATE`). A new
// answer key travels with its own proofs, since the link key alone can't install one (registry.ts).
//
// The sending device signs `userMessageSigningInput` with the key it answers cards with (`AnswerKey.signUserMessage`
// on a desktop's app). The relaying computer passes the message on as it came; the receiver checks it with
// `verifyUserMessage` against its own registry, and a message without a good signature still arrives, as a `peer`
// turn (lane D's host decides that).
import { DEVICES_METHODS } from "@waifucave/moss-protocol";
import type { z } from "zod";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { LinkTransport } from "../contracts/link-transport";
import { fromBase64, toBase64 } from "../identity/bytes";
import type { DeviceKey } from "../identity/device-key";
import { type AnswerKeyProof, type AnswerKeyRecord, type FileDeviceRegistry, type PeerProgramKeys, type PeerUpdate, type PendingProgramKey, peerUpdateStatement, programKeysStatement } from "../devices/registry";
import type { Program } from "@waifucave/moss-protocol";
import type { ApprovalRequest } from "../contracts/approval-broker";
import type { CardOpener } from "../devices/rpc";
import { answerKeyWords } from "../identity/sas";
import { nameInLine } from "../approvals/title-name";
import { verbs } from "../approvals/verbs";

export type RelayParams = z.input<typeof DEVICES_METHODS.peerSessionDeliver.params>;

/** Sends a user's message to the computer running its bot; resolves with the seq that computer gave it. */
export async function relayUserMessage(transport: Pick<LinkTransport, "connect">, computer: string, params: RelayParams): Promise<{ seq: number }> {
  const parsed = DEVICES_METHODS.peerSessionDeliver.params.safeParse(params);
  if (!parsed.success) throw new ContractError("invalid", "peer.session.send: bad params");
  const link = await transport.connect(computer);
  return link.request<{ seq: number }>(DEVICES_METHODS.peerSessionDeliver.name, parsed.data);
}

/** Takes relayed messages for lane D's host: only from a paired computer, with the params the protocol says. `deliver`
 *  is D's (it checks the signature with `verifyUserMessage` and decides the turn's origin). */
export function mountUserMessageRelay(
  transport: Pick<LinkTransport, "handle">,
  registry: Pick<FileDeviceRegistry, "get">,
  deliver: (params: z.output<typeof DEVICES_METHODS.peerSessionDeliver.params>, from: string) => Promise<{ seq: number }>,
): Unsubscribe {
  return transport.handle(DEVICES_METHODS.peerSessionDeliver.name, async (raw, from) => {
    const relayer = registry.get(from);
    if (!relayer || relayer.revokedAt !== undefined || !relayer.runsCore) throw new ContractError("refused", "only a paired environment relays a message");
    const parsed = DEVICES_METHODS.peerSessionDeliver.params.safeParse(raw);
    if (!parsed.success) throw new ContractError("invalid", "peer.session.send: bad params");
    return deliver(parsed.data, from);
  });
}

/** The link's own notification for a device's signed name and answer key (not a protocol method: it never leaves
 *  the link). */
export const DEVICE_UPDATE = "link.device.update";

/** The link's own notification of when each computer's home was first set up (`{dates: {deviceId: ms}}`): every date the sender knows,
 *  its own among them, sent on every link that comes up and again when it learns a new one, so computers never linked to each other
 *  still rank the same (`FileDeviceRegistry.applySince`). An older engine has no handler for it and drops it. */
export const DEVICE_SINCE = "link.device.since";

/** The link's own request to rename the receiving computer (`device.rename` of another device, S4 of H-M1's review):
 *  a computer's name is its own, so a rename made elsewhere goes to it, and it tells everyone with its signed update.
 *  Taken only from a paired computer; a name is no grant (`device.rename` is a `core` change, not a sensitive one). */
export const DEVICE_RENAME = "link.device.rename";

/** Asks `computer` to take a new name; resolves once it has. */
export async function renameRemote(transport: Pick<LinkTransport, "connect">, computer: string, name: string): Promise<void> {
  const link = await transport.connect(computer);
  await link.request(DEVICE_RENAME, { name });
}

/** Takes renames of this computer made on the user's other computers. */
export function mountRenameRequests(transport: Pick<LinkTransport, "handle">, registry: FileDeviceRegistry): Unsubscribe {
  return transport.handle(DEVICE_RENAME, async (raw, from) => {
    const sender = registry.get(from);
    if (!sender || sender.revokedAt !== undefined || !sender.runsCore) throw new ContractError("refused", "only a paired environment renames this one");
    const name = (raw as { name?: unknown } | undefined)?.name;
    if (typeof name !== "string") throw new ContractError("invalid", "a rename names the new name");
    await registry.rename(registry.self().id, name);
    return { ok: true };
  });
}

interface UpdateWire {
  update: PeerUpdate;
  signature: string;
  /** The answer key's own proofs (B1): the app's registration of it and the hand-overs from earlier keys. */
  proof?: AnswerKeyProof;
}

/** Keeps the peers' records of this device current, and takes theirs: on every link that comes up, and whenever this
 *  device's name or answer key changes. */
export function shareDeviceUpdates(
  o: { transport: Pick<LinkTransport, "connect" | "links" | "watch" | "onNotify">; registry: FileDeviceRegistry; key: DeviceKey; clock: { now(): number } },
): Unsubscribe {
  const own = (): UpdateWire => {
    const self = o.registry.self();
    // Strictly after the last one sent, so a receiver's replay check never drops a real change.
    const at = Math.max(Math.floor(o.clock.now()), lastAt + 1);
    lastAt = at;
    const update: PeerUpdate = {
      name: self.name, ...(self.computer ? { computer: self.computer } : {}),
      // With its algorithm when it isn't Ed25519 (B's #187), which the update's signature covers.
      answerKey: self.answerKey
        ? { publicKey: self.answerKey.publicKey, held: self.answerKey.held, ...((self.answerKey as AnswerKeyRecord).alg === "p256" ? { alg: "p256" as const } : {}) }
        : null,
      at,
    };
    const proof = o.registry.ownAnswerKeyProof();
    return { update, signature: toBase64(o.key.sign(peerUpdateStatement(self.id, update))), ...(proof && update.answerKey ? { proof } : {}) };
  };
  let lastAt = 0;
  const send = (peer: string) => {
    void o.transport.connect(peer).then((link) => link.notify(DEVICE_UPDATE, own())).catch(() => undefined);
  };
  const offs: Unsubscribe[] = [];
  const sendSince = (peer: string) => {
    void o.transport.connect(peer).then((link) => link.notify(DEVICE_SINCE, { dates: o.registry.sinceAll() })).catch(() => undefined);
  };
  offs.push(o.transport.onNotify(DEVICE_SINCE, (raw, from) => {
    if (!o.registry.applySince(from, (raw as { dates?: unknown } | undefined)?.dates)) return;
    // What was new here may be new to the others too (this computer is the one that links them).
    for (const l of o.transport.links()) if (l.up && l.peer !== from) sendSince(l.peer);
  }));
  offs.push(o.transport.onNotify(DEVICE_UPDATE, (raw, from) => {
    const m = raw as Partial<UpdateWire> | undefined;
    const sig = typeof m?.signature === "string" ? fromBase64(m.signature) : null;
    if (!m?.update || typeof m.update.at !== "number" || !sig) return;
    // Only the sender's own record: `from` is the device the link authenticated, so no peer updates a third one.
    const proof = typeof m.proof === "object" && m.proof !== null ? m.proof : undefined;
    void o.registry.applyPeerUpdate(from, m.update, sig, proof);
  }));
  // Once per link coming up, not on every change of its path or round trip.
  const up = new Set<string>();
  offs.push(o.transport.watch((v) => {
    if (v.up && !up.has(v.peer)) {
      up.add(v.peer);
      send(v.peer);
      sendSince(v.peer);
    } else if (!v.up) up.delete(v.peer);
  }));
  offs.push(o.registry.watch((c) => {
    if (c.type !== "changed" || c.device.id !== o.registry.self().id) return;
    for (const l of o.transport.links()) if (l.up) send(l.peer);
  }));
  return () => {
    for (const off of offs.splice(0)) off();
  };
}

/** A computer's program answer keys, to its peers (lane XC): MOSS's, the host's (and MOSS Code's where it has no single
 *  key), each with its own registration, so a yes pressed in any of them is a signed answer another computer checks. */
export const DEVICE_PROGRAM_KEYS = "link.device.programKeys";

interface ProgramKeysWire {
  keys: PeerProgramKeys["keys"];
  at: number;
  signature: string;
}

/** Sends this computer's program keys on every link that comes up and whenever one is registered, and takes each peer's
 *  from its own link alone (`from` is the device the link authenticated; the registry checks every key's own
 *  registration). A peer on an older build serves no such notify and drops it. */
export function shareProgramKeys(
  o: {
    transport: Pick<LinkTransport, "connect" | "links" | "watch" | "onNotify">;
    registry: FileDeviceRegistry;
    key: DeviceKey;
    programs: { registrations(device: string): PeerProgramKeys["keys"]; watch(fn: (change: { device: string }) => void): Unsubscribe };
    clock: { now(): number };
    /** This computer's cards (lane C's broker): a peer's new key with no hand-over asks the person here (xc-6). None,
     *  such a key just waits. */
    openCard?: CardOpener;
    log?: (line: string) => void;
  },
): Unsubscribe {
  let lastAt = 0;
  const own = (): ProgramKeysWire => {
    const self = o.registry.self().id;
    const at = Math.max(Math.floor(o.clock.now()), lastAt + 1);
    lastAt = at;
    const msg: PeerProgramKeys = { keys: o.programs.registrations(self), at };
    return { ...msg, signature: toBase64(o.key.sign(programKeysStatement(self, msg))) };
  };
  const send = (peer: string) => {
    void o.transport.connect(peer).then((link) => link.notify(DEVICE_PROGRAM_KEYS, own())).catch(() => undefined);
  };
  const offs: Unsubscribe[] = [];
  offs.push(o.transport.onNotify(DEVICE_PROGRAM_KEYS, (raw, from) => {
    const m = raw as Partial<ProgramKeysWire> | undefined;
    const sig = typeof m?.signature === "string" ? fromBase64(m.signature) : null;
    if (!m || typeof m.at !== "number" || !Array.isArray(m.keys) || !sig) return;
    void o.registry.applyPeerProgramKeys(from, { keys: m.keys, at: m.at }, sig).catch(() => false);
  }));
  const up = new Set<string>();
  offs.push(o.transport.watch((v) => {
    if (v.up && !up.has(v.peer)) {
      up.add(v.peer);
      send(v.peer);
    } else if (!v.up) up.delete(v.peer);
  }));
  offs.push(o.programs.watch((c) => {
    if (c.device !== o.registry.self().id) return;
    for (const l of o.transport.links()) if (l.up) send(l.peer);
  }));
  if (o.openCard !== undefined) offs.push(askAboutNewProgramKeys({ registry: o.registry, openCard: o.openCard, ...(o.log ? { log: o.log } : {}) }));
  return () => {
    for (const off of offs.splice(0)) off();
  };
}

/** A program's name as the person knows it. */
const PROGRAM_NAMES: Record<Program, string> = { moss: "MOSS", code: "MOSS Code", host: "MOSS's background part" };

/** The card on THIS computer for a paired computer's new program key that came with no hand-over (lane XC, xc-6):
 *  one card per device and program; a newer key withdraws the open card and raises one for itself. The card is about
 *  the presenting device (`aboutDevice`), so that device never sees it and never answers it, by its own link or as a
 *  signed answer another computer relays; it waits for the person (no expiry). A yes takes the key; the person's no
 *  declines it for good; a withdrawn card (a newer key, a hand-over that landed, a revoke, a stop) settles nothing.
 *  A key still waiting when this computer starts is asked about again. */
export function askAboutNewProgramKeys(o: { registry: FileDeviceRegistry; openCard: CardOpener; log?: (line: string) => void }): Unsubscribe {
  const open = new Map<string, { publicKey: string; stop: AbortController }>();
  const slot = (device: string, program: Program) => `${device}\n${program}`;
  const withdraw = (device: string, program: Program) => {
    const s = slot(device, program);
    const card = open.get(s);
    if (card === undefined) return;
    open.delete(s);
    card.stop.abort();
  };
  const ask = (device: string, program: Program, key: PendingProgramKey) => {
    const s = slot(device, program);
    if (open.get(s)?.publicKey === key.publicKey) return;
    withdraw(device, program);
    const stop = new AbortController();
    open.set(s, { publicKey: key.publicKey, stop });
    const name = o.registry.get(device)?.name ?? "an environment";
    const req: ApprovalRequest & { waitsForUser: true } = {
      kind: "change", change: "peer-answer-key", origin: "user", computers: [], effect: "other", aboutDevice: device, waitsForUser: true,
      // The engine's words never hold a device's name: it is a row of its own, as on the other device cards.
      fields: {
        title: { type: "text", text: `Accept a new key for ${PROGRAM_NAMES[program]}?` },
        what: { type: "text", text: `${PROGRAM_NAMES[program]} on the environment below has a new answer key. Compare the four words with what its Settings show. If you didn't reinstall it there or clear its data, say no.` },
        detail: { type: "rows", rows: [{ label: "Environment", value: name, name: true }, { label: "Key", value: answerKeyWords(key.publicKey).join(" "), name: true }] },
      },
      words: { title: "Accept a new key?", line: `${PROGRAM_NAMES[program]} on ${nameInLine(name) ?? "another environment"} has a new key. Compare the four words with its Settings.`, acts: ["detail"] },
      options: verbs("Accept"),
    };
    void (async () => {
      let opened: Awaited<ReturnType<CardOpener>>;
      try {
        opened = await o.openCard(req, { signal: stop.signal });
      } catch (e) {
        o.log?.(`[devices] the card for ${name}'s new ${PROGRAM_NAMES[program]} key couldn't be shown: ${e instanceof Error ? e.message : String(e)}`);
        if (open.get(s)?.stop === stop) open.delete(s);
        return;
      }
      const allowed = await opened.allowed.catch(() => false);
      // Withdrawn (a newer key, a hand-over that landed, a revoke): nothing to settle.
      if (stop.signal.aborted || open.get(s)?.stop !== stop) return;
      open.delete(s);
      // The person's own no (on the card) declines the key; anything else that ended the card (the computer stopping, a
      // broker swapped) leaves it waiting, to be asked about again. An opener that can't say whether the person answered
      // declines nothing.
      const byCard = (opened as { answered?: Promise<boolean> }).answered;
      const theirs = byCard === undefined ? false : await byCard.catch(() => false);
      if (allowed) o.registry.settlePendingProgramKey(device, program, key.publicKey, true);
      else if (theirs) o.registry.settlePendingProgramKey(device, program, key.publicKey, false);
    })();
  };
  const off = o.registry.watchProgramKeys((e) => {
    if (e.type === "pending") ask(e.device, e.program, e.key);
    else withdraw(e.device, e.program);
  });
  for (const p of o.registry.pendingProgramKeys()) ask(p.device, p.program, p.key);
  return () => {
    off();
    for (const card of open.values()) card.stop.abort();
    open.clear();
  };
}
