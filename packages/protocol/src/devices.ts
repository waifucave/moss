// MOSS protocol area: devices and links (spec §6.4, §8). Owner: lane H (identity, devices, links, sync, the
// lease and the shared clock). Pinned by lane B at M0; spike S1 chose iroh (lane H's report of November 5).
//
// Every paired device has its own Ed25519 key, and each pair keeps one persistent encrypted link (§8.2). The main
// computer holds a short lease renewed through the waifucave handshake; another computer takes over only after it
// lapses (§6.4). Peer methods run daemon to daemon over that link; a peer acts for the user who called on its own
// computer, under the same allow lists (`peer.call`).
import { z } from "zod";
import { utf16 } from "./strings";
import {
  BotId, Caller, CardId, ChangeResult, ComputerName, DeviceId, DeviceOs, Empty, FencingToken, Ok, Os, SessionId, Text, Timestamp, TreePath,
} from "./common";

/** What a computer answers another of the person's about starting a session on it (`link.agent.place`): the `agent.*`
 *  calls by their names, the two halves of a worktree (`agent.start` makes it before the session and drops it when the
 *  session didn't start), and a file of the person's message for a session whose agent runs there. */
export const AGENT_PLACE_CALLS = ["agent.backends", "agent.options", "agent.folders", "agent.repositories", "agent.clone", "agent.cloneStatus", "agent.cloneStop", "worktree.make", "worktree.drop", "file.put", "picture.put",
  "move.look", "move.pack", "move.read", "move.same", "move.plan", "move.begin", "move.write", "move.place", "move.keep", "move.drop", "move.session", "move.take", "move.settle", "session.act", "session.told", "session.begin", "session.file", "session.made", "session.delete",
  "projects.begin", "agent.begin",
  "session.offer", "session.cards", "list.changed", "session.terminals"] as const;
export type AgentPlaceCall = (typeof AGENT_PLACE_CALLS)[number];

/** What the account's deletion still has waifucave confirm (services/accounts PROTOCOL.md, "Deleting the account"). */
export const AccountDeletionStep = z.enum(["hooks", "push", "handshake", "cloud", "sign-in"]);
export type AccountDeletionStep = z.infer<typeof AccountDeletionStep>;
import { SignedCardAnswer } from "./approvals";
import { NOT_A_SETTING } from "./chat-reach";
import { LIBRARY_LINK, LIBRARY_LINK_CALLS } from "./library";
import { coreEvent, defineEvent, defineMethod } from "./rpc";
import { PingWhen } from "./ping";
import { SEND_SUMMARY_MAX } from "./session-graph";
import { CommandApprovalNote, RoutineRunView, SESSION_WORK_CALLS, SESSION_WORK_BRANCHES_MAX, SessionWork, SpokenWords, UserMessageInput } from "./sessions";

/** The add card's sentence and rows (`device-add`, raised by the engine's `devices/rpc.ts`): the engine writes them and the app's sealed
 *  pages read them back, so the four words are drawn large and numbered on the card the engine opens and nowhere else. The words are
 *  carried by no new field: they stay in the card's `what` text, exactly as before. */
export const ADD_CARD_WORDS_LEAD = "Check that these four words are the same on the other device's screen: ";
/** The add card's rows: what the other device calls itself, what it says it is, and the computer it would join. */
export const ADD_CARD_ROW_LABELS = { name: "The name it gives itself", kind: "What it says it is", joins: "It would join" } as const;
/** What a device is, in the words every list of devices says it with (Settings, the phones): a card says it with the same. */
export const deviceKindWords = (kind: string): string => (kind === "phone" ? "Phone" : kind === "browser" ? "Browser" : "Environment");
/** The four words of an add card's `what` text, or `undefined` when the text is not the engine's own sentence with four words. */
export function addCardWordsOf(what: unknown): readonly [string, string, string, string] | undefined {
  if (typeof what !== "string" || !what.startsWith(ADD_CARD_WORDS_LEAD)) return undefined;
  const words = what.slice(ADD_CARD_WORDS_LEAD.length).split(" ");
  if (words.length !== 4 || !words.every((w) => /^[a-z]+(?:-[a-z]+)*$/.test(w) && w.length <= 24)) return undefined;
  return [words[0]!, words[1]!, words[2]!, words[3]!];
}

export const DeviceKind = z.enum(["desktop", "server", "cloud", "phone", "browser"]);
export type DeviceKind = z.infer<typeof DeviceKind>;

/** Which of the two phone apps a paired phone is: MOSS (the bots) or MOSS Code (sessions with coding agents). The program
 *  names (`WindowProgram`, surfaces.ts: `PHONE_APPS` is the same list, checked in `push-routing.ts`; written out here
 *  because surfaces.ts imports this file). It is recorded once, in the pairing exchange (`DeviceRecord.app`, links/pairing.ts), and
 *  never changes: a paired phone can't later claim to be the other app. A phone that paired without one, or through the
 *  account, has none. It decides only where a push goes (push-routing.ts), never what the phone may list or answer. */
export const PHONE_APPS = ["moss", "code"] as const;
export const PhoneApp = z.enum(PHONE_APPS);
export type PhoneApp = z.infer<typeof PhoneApp>;

/** How a link reaches its peer (§8.2): the same LAN, direct over the internet, or through a relay plugin. */
export const LinkPath = z.enum(["lan", "direct", "relay"]);
export type LinkPath = z.infer<typeof LinkPath>;

export const LinkView = z.object({
  peer: DeviceId,
  up: z.boolean(),
  path: LinkPath.optional(),
  /** The relay plugin carrying it, when `path` is `relay`. */
  relay: utf16(128).optional(),
  rttMs: z.number().nonnegative().optional(),
  since: Timestamp.optional(),
  /** What the peer's `peer.hello` named on the live connection (its tree protocol among them, `treeFeature`). */
  features: z.array(utf16(64)).max(64).optional(),
});
export type LinkView = z.infer<typeof LinkView>;

/** Who may answer another computer's card with a signature (the owner's decision on review N1): a phone, with its own
 *  key, or any desktop, with a key its app holds apart from the core's link key, so plugin code can't sign with it
 *  where the OS allows: a Keychain item on macOS (`keychain`, limited to the signed app as `app-keychain`), a TPM-held
 *  key (`tpm`) on Windows. `dpapi` and `secret-service` name at-rest storage only — no protection from code running as
 *  the user — and the picker never chooses them today. Where the OS can't keep it from plugin code, the owner accepted
 *  the risk: "any desktop may answer; a compromised plugin on a Windows or Linux computer could approve actions on other
 *  computers". Servers, cloud computers and browsers never sign. `none` names a key the OS can't keep apart. Never
 *  `hello`: no biometric or passcode prompts anywhere (the owner's decision). */
export const ANSWER_KEY_HOLDERS = ["secure-enclave", "keystore", "keychain", "app-keychain", "tpm", "dpapi", "secret-service", "none"] as const;
export const AnswerKeyHolder = z.enum(ANSWER_KEY_HOLDERS);
export type AnswerKeyHolder = z.infer<typeof AnswerKeyHolder>;

/** What the OS offers the app to keep a key from other code on the same computer. Phones name their own holder at
 *  pairing; this is the desktop's choice. `dpapi` and `secret-service` name at-rest storage only — no protection
 *  from code running as the user — and the picker below never chooses them today. */
export interface AnswerKeyProtections {
  /** macOS: a Keychain item for the key. */
  keychain?: boolean;
  /** macOS: a Keychain item whose access list names only the signed app. */
  appKeychain?: boolean;
  /** Windows: the TPM can hold it, with no PIN or Hello gesture to use it. */
  tpm?: boolean;
  /** Windows: DPAPI encrypts it to this user (at rest only). */
  dpapi?: boolean;
  /** Linux: the Secret Service holds it (at rest only). */
  secretService?: boolean;
}

/** How the key will be held, from the computer's OS and what it offers; `none` when nothing keeps plugin code from
 *  it. Windows without a TPM, and Linux, return `none`: plugin code running as the user can reach DPAPI and the
 *  Secret Service. Pure, beside the type, so the core and the desktop choose from one place (no app-to-core
 *  dependency). */
export function answerKeyHolderFor(os: Os, available: AnswerKeyProtections): AnswerKeyHolder {
  if (os === "macos") {
    if (available.appKeychain === true) return "app-keychain";
    if (available.keychain === true) return "keychain";
    return "none";
  }
  if (os === "windows") {
    if (available.tpm === true) return "tpm";
    return "none";
  }
  return "none";
}

/** The answer key's algorithm (lanes H and I): `p256` for a key the Secure Enclave or a TPM holds (raw
 *  uncompressed point, 65 bytes; signatures are ECDSA over SHA-256, `r‖s`, 64 bytes), `ed25519` for one in software.
 *  Verification picks it from the record; the registration statement covers it. Absent is `ed25519`. */
export const AnswerKeyAlg = z.enum(["ed25519", "p256"]);
export type AnswerKeyAlg = z.infer<typeof AnswerKeyAlg>;

export const DeviceView = z.object({
  id: DeviceId,
  name: utf16(63, 1),
  kind: DeviceKind,
  os: DeviceOs.optional(),
  /** Runs moss-core, so it is a computer in the tree (§9.1) and can take over (§6.4). */
  runsCore: z.boolean(),
  /** Its folder-tree name, for a device that runs moss-core. */
  computer: ComputerName.optional(),
  hasDisplay: z.boolean().optional(),
  /** For a phone: the app it paired as (`PhoneApp`); absent for any other device and for a phone that recorded none. */
  app: PhoneApp.optional(),
  /** Apps authenticated for this phone, grouped only after a signed introduction. */
  apps: z.array(PhoneApp).max(2).optional(),
  online: z.boolean(),
  link: LinkView.optional(),
  /** A computer's answer keys, each program's as four words in the pairing card's short form (lane XC, xc-6): this
   *  computer's own, and for a paired computer the ones this computer holds for it, so the person can compare them with
   *  the words a "new key" card shows. Read-only; never the key itself. */
  keys: z.array(z.object({ program: z.enum(["moss", "code", "host"]), words: z.array(utf16(16, 1)).length(4) })).max(3).optional(),
  isThis: z.boolean(),
  isMain: z.boolean(),
  /** The paired phone that asked (any of its apps and keys), so it knows its own row. */
  isCaller: z.literal(true).optional(),
  addedAt: Timestamp,
  lastSeenAt: Timestamp.optional(),
  /** How its app's answer key is held, for a device that may answer cards; absent for one that can't. */
  answers: z.object({ held: AnswerKeyHolder, alg: AnswerKeyAlg.optional() }).optional(),
  /** A desktop's answer keys per program (spec revision 19, ruling C: MOSS, MOSS Code and the host each hold their own);
   *  absent from an engine that keeps one key per device. */
  answersBy: z.array(z.object({ program: z.enum(["moss", "code", "host"]), held: AnswerKeyHolder, alg: AnswerKeyAlg.optional() })).max(3).optional(),
});
export type DeviceView = z.infer<typeof DeviceView>;

/** The main computer's lease (§6.4). Events carry its `epoch`; a main that can't renew stops starting turns, tool
 *  calls and memory writes before `expiresAt`, with a margin for clock error. */
export const LeaseView = z.object({
  /** The computer the user chose, or that was chosen automatically (§6.4). */
  main: DeviceId.nullable(),
  holder: DeviceId.nullable(),
  /** Who `holder` is to this device, so a client shows it without guessing (lane H): this device (`self`), a computer
   *  this device knows (`computer`, by its name), or a device it doesn't know (`unknown`: not paired with this one yet,
   *  or removed), shown as "held by a computer this one doesn't know". Null with no holder. The core fills it in
   *  `main.get` and `lease_changed`; a lease's own state, before the core names its holder, leaves it out. */
  heldBy: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("self") }),
    z.object({ kind: z.literal("computer"), computer: ComputerName }),
    z.object({ kind: z.literal("unknown") }),
  ]).nullable().optional(),
  /** The lease's scope: the account's, or the account-less devices' group's (item 85); with `epoch`, its fencing token. */
  scope: utf16(128, 1).optional(),
  epoch: z.number().int().nonnegative(),
  expiresAt: Timestamp.nullable(),
  /** The one device that refreshes rotating logins (§8.5). */
  refresher: DeviceId.nullable(),
  state: z.enum(["held", "lapsed", "unreachable", "handing-over"]),
});
export type LeaseView = z.infer<typeof LeaseView>;

/** The shared clock on this device (§6.4): its offset from the reference, measured over the link. */
export const ClockView = z.object({
  reference: z.union([DeviceId, z.literal("public")]),
  offsetMs: z.number(),
  accuracyMs: z.number().nonnegative(),
  synced: z.boolean(),
});
export type ClockView = z.infer<typeof ClockView>;

export const AccountView = z.object({
  signedIn: z.boolean(),
  provider: z.enum(["email", "discord", "google"]).optional(),
  user: z.object({ id: utf16(128), email: utf16(320).optional(), name: utf16(200).optional() }).optional(),
});
export type AccountView = z.infer<typeof AccountView>;

/** The relay this computer's links use (§8.3): n0's public relays (the default), none (a pair that can't connect directly then
 *  can't connect), or the person's own relay server by its address (`https://`). A cloud computer's relay and a Cloudflare
 *  relay are relay plugins, which the links don't take yet. */
export const RelayView = z.object({
  mode: z.enum(["n0", "off", "custom"]),
  url: utf16(2048, 1).optional(),
});
export type RelayView = z.infer<typeof RelayView>;

/** No-account pairing (§8.1): a code or QR, plus the inherited 4-word check. */
export const PairingView = z.object({
  pairingId: utf16(128, 1),
  code: utf16(64, 1).optional(),
  /** What the QR encodes. */
  qr: utf16(4096).optional(),
  words: z.array(utf16(32)).length(4).optional(),
  peerName: utf16(63, 1).optional(),
  expiresAt: Timestamp,
});

/** An append-only stream two devices replicate (§8.5): `transcript:<session>`, `memory:<bot>`, `plugins`,
 *  `credentials`, `settings`, `routines`, `usage`. Lane H settles the streams and their payloads at H-M3.
 *  The rule H-M3 keeps (review N7): a receiver never takes a grant from a peer's stream (`PEER_STREAM_GRANTS`, every
 *  §5.5 sensitive change) without its own card answered here or a signed answer bound to that change
 *  (`verifySignedAnswer`). Such an entry is kept as a request that waits for that answer; it never takes effect from
 *  the stream alone. */
export const SyncStream = utf16(256, 1).regex(/^[a-z][a-z-]*(:[A-Za-z0-9._:/-]+)?$/);
/** What a peer's sync entry can never grant by itself (review N7): every §5.5 sensitive change. A plugin's OK, a
 *  computer's level, a saved rule, a raised routine level; adding or revoking a device and choosing the main computer;
 *  a development folder, a trusted repo, a connector permission; the 18+ confirmation; and a replaced provider
 *  credential. The one exception is the owner's ruling of 2026-12-12 ("carry the OK"): the synced plugin list's record may
 *  carry the person's OK for a plugin's tree (`plugin-ok`, kept here as the label of that card), and a computer counts it
 *  only for the same tree hash, computed there from its own files, from a record and an OK of computers of the person's
 *  now. A different or changed tree still asks. */
export const PEER_STREAM_GRANTS = [
  "plugin-ok", "computer-level", "saved-rule", "routine-level-raise", "device-add", "device-revoke", "main-computer",
  "dev-folder", "repo-trust", "connector-permission", "adult-confirmation", "provider-credential",
] as const;
export type PeerStreamGrant = (typeof PEER_STREAM_GRANTS)[number];

export const SyncEntry = z.object({
  seq: z.number().int().nonnegative(),
  epoch: z.number().int().nonnegative(),
  ts: Timestamp,
  device: DeviceId,
  /** End-to-end encrypted where the stream holds secrets (credentials). */
  payload: z.unknown(),
});
export type SyncEntry = z.infer<typeof SyncEntry>;

/** A link's connection number between two devices (H-M1's ask), which ranks their connections so both ends keep the
 *  same one: the dialer proposes one, and the answer is the larger of that and one past the last the answerer took. */
const ConnSeq = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/** An Ed25519 public key or signature, base64. */
const Base64Key = utf16(256, 1).regex(/^[A-Za-z0-9+/]+={0,2}$/);
/** A sending computer's id for one delivery over the link (`link.session.deliver`, `link.session.stop`). */
export const DeliveryId = utf16(128, 8).regex(/^[A-Za-z0-9_-]+$/);

/** The link hello's feature of a computer whose `link.session.deliver` takes a notice's `approval` (a bot's command that
 *  waited for the person). A sender leaves the field out for a computer whose hello doesn't name it: an older MOSS takes
 *  the notice without it. */
export const LINK_FEATURE_APPROVAL_NOTE = "session-deliver.approval";

/** The same for a failed report's and a failed run's `said`: the sentence the person reads in place of `text`, which the
 *  model reads. Without it the receiver words the text itself. */
export const LINK_FEATURE_SAID = "session-deliver.said";

/** The same for a session's message's `summary`: its one line on the person's screens. An older MOSS takes the message without it. */
export const LINK_FEATURE_SUMMARY = "session-deliver.summary";

/** The same for a session's message's or report's `unasked`: the turn it comes from goes back to a bot alone. An older MOSS takes the message without it. */
export const LINK_FEATURE_UNASKED = "session-deliver.unasked";

/** The same for its `outside`: that turn goes back to a message from outside that a plugin handed in, so what it sets going spends none of the person's
 *  money. An older MOSS takes the message without it. */
export const LINK_FEATURE_OUTSIDE = "session-deliver.outside";

/** The same for a notice's `ping`: a person's or a script's `moss ping`, which waits for the running turn's end or joins it (`now`). An older MOSS takes
 *  the notice without it, and lets it join as any other. */
export const LINK_FEATURE_PING = "session-deliver.ping";

/** The hello's feature of an environment where a background command another one started outlives a lost link (`tool.run`'s `keep`, `tool.follow`). On one that
 *  doesn't name it, the command ends with the link. */
export const LINK_FEATURE_KEPT_COMMANDS = "tool-run.keep";

/** The hello's feature of an environment that takes a bot's routine from another (`link.routines`). One that doesn't name it is sent none: the routine runs on where it is. */
export const LINK_FEATURE_ROUTINES = "routines-1";

/** A bot's routine on its way to the main environment (the engine's `routines/hand-over.ts`). */
export const HandedRoutine = z.object({
  id: utf16(128, 1), bot: BotId,
  /** When it was set aside there: names this one handing over, so that asked again it is taken once. */
  at: Timestamp,
  /** Its file: the name in its bot's folder, without the ending, and the text. */
  name: utf16(128, 1), text: utf16(200_000, 1),
  /** Its last runs, the latest last, and when each of its triggers last came. */
  runs: z.array(RoutineRunView).max(200), fires: z.record(utf16(160), Timestamp),
  /** The time zone its schedule was read in there. */
  zone: utf16(64, 1),
  /** Runs its bot is still to be told of (`routines/not-run.ts`). */
  owed: z.unknown().optional(),
});
export type HandedRoutine = z.infer<typeof HandedRoutine>;

export const PhonePush = z.object({
  v: z.literal(1), front: z.boolean().optional(), off: z.boolean().optional(),
  registration: z.object({
    app: PhoneApp, env: z.enum(["sandbox", "production", "fcm"]), token: utf16(4096, 64),
    publicKey: utf16(43, 43), at: Timestamp, signature: utf16(86, 86),
  }).optional(),
});
export type PhonePush = z.infer<typeof PhonePush>;

export const DEVICES_METHODS = {
  phonePush: defineMethod({
    name: "phone.push", owner: "H", roles: ["remote"], userOnly: true,
    chat: NOT_A_SETTING.programs,
    params: PhonePush,
    result: z.object({
      v: z.literal(1), status: z.enum(["setup", "ready", "registered", "off"]),
      account: z.string().optional(), device: DeviceId.optional(), phone: DeviceId.optional(),
      kid: utf16(22, 22).optional(), key: utf16(43, 43).optional(),
      /** With `front`: how many things wait for the person in this phone's app, for its icon, and what they are about (a bot's id, else a session's): a
       *  notification about anything else is over. Without `waits` there are too many to name. */
      badge: z.number().int().nonnegative().optional(), waits: z.array(utf16(200, 1)).max(40).optional(),
    }),
    doc: "A paired phone reports presence and hears what waits for the person, requests the signing context, registers for sealed alerts or withdraws.",
  }),
  deviceList: defineMethod({
    name: "device.list", owner: "H", roles: ["app", "cli", "remote", "layer"], capability: "devices.read",
    params: Empty,
    result: z.object({
      devices: z.array(DeviceView),
      /** Devices of the person's that this computer alone removed, before their devices were one group: the others have them, and
       *  `device.addBack` brings one back here. Beside the list, so a client that doesn't know them shows none. */
      removedHere: z.array(DeviceView).max(64).optional(),
      /** Devices this environment's list names that its MOSS never confirmed (the list was changed from outside): none of
       *  them is let in. Paired again, one is back; `device.revoke` takes it out of the list. Beside the list, as those above. */
      unconfirmed: z.array(DeviceView).max(64).optional(),
    }),
    doc: "Every device of the person's, phones and browsers included, with its link: the same list on each of their environments (§8.1).",
  }),
  deviceEnvironments: defineMethod({
    name: "device.environments", owner: "H", roles: ["remote"],
    params: Empty,
    result: z.object({
      environments: z.array(z.object({
        id: DeviceId, name: utf16(63, 1), os: DeviceOs.optional(), computer: ComputerName.optional(),
        /** Its link key, base64: what a dial to it must prove. */
        publicKey: utf16(256, 1).regex(/^[A-Za-z0-9+/]+={0,2}$/),
        /** Where it was last reached: its relay, and `ip:port` addresses. Hints only. */
        relay: utf16(2048, 1).optional(), addrs: z.array(utf16(64, 1)).max(8),
        isThis: z.boolean(), isMain: z.boolean(), online: z.boolean(),
      })).max(64),
      /** The signed statements of who belongs, as this environment holds them (core's devices/belong.ts): a phone takes an environment
       *  only on these, checked by itself, never on the list alone. */
      statements: z.object({ ins: z.array(z.unknown()).max(1024), outs: z.array(z.unknown()).max(1024), same: z.array(z.unknown()).max(1024) }),
      /** The key that the phone's other app has here, when it has one: what the app that asks names when it introduces that app once more. */
      otherApp: DeviceId.optional(),
    }),
    doc: "The person's environments with what a paired phone needs to link with each of them: paired with one, it belongs to all, and each takes its link and checks its answers itself (§8.1).",
  }),
  deviceSamePhone: defineMethod({
    name: "device.samePhone", owner: "H", roles: ["remote"], userOnly: true, change: "core",
    chat: NOT_A_SETTING.programs,
    params: z.object({ publicKey: Base64Key, sig: Base64Key }), result: Ok,
    doc: "A paired phone says that another of its keys here is its own too (`sig`: that key's, over this environment and both ids): one device in every list, removed and left as one. It lets no key in and gives none anything.",
  }),
  deviceReplacesPhone: defineMethod({
    name: "device.replacesPhone", owner: "H", roles: ["remote"], userOnly: true, change: "core",
    chat: NOT_A_SETTING.programs,
    params: z.object({ publicKey: Base64Key, sig: Base64Key }), result: Ok,
    doc: "A phone paired anew says which key it had before (`sig`: that key's, over this environment and both ids): the old entry is removed for all of the person's devices, and the phone's other app goes on beside the new one. It lets no key in.",
  }),
  deviceLeave: defineMethod({
    name: "device.leave", owner: "H", roles: ["app", "cli", "remote"], userOnly: true, change: "sensitive",
    chat: { action: "device.leave" },
    params: Empty, result: ChangeResult,
    doc: "This device leaves the person's devices: it is alone at once, and the others drop it as they hear of it. From a phone, the phone leaves. The main environment hands that role on first (`main.set`).",
  }),
  deviceAddBack: defineMethod({
    name: "device.addBack", owner: "H", roles: ["app", "cli"], userOnly: true, change: "sensitive",
    chat: { action: "device.addBack" },
    params: z.object({ id: DeviceId }), result: ChangeResult,
    doc: "Adds back a device that only this environment had removed, while the person's others kept it (`removedHere` of `device.list`).",
  }),
  deviceRename: defineMethod({
    name: "device.rename", owner: "H", roles: ["app", "cli", "remote"], userOnly: true, change: "core",
    chat: { action: "device.rename" },
    params: z.object({ id: DeviceId, name: utf16(63, 1) }), result: ChangeResult,
    doc: "Renames a device; a computer keeps its old tree name as an alias (§9.1).",
  }),
  deviceRevoke: defineMethod({
    name: "device.revoke", owner: "H", roles: ["app", "cli", "remote"], userOnly: true, change: "sensitive",
    chat: { action: "device.revoke" },
    params: z.object({ id: DeviceId }), result: ChangeResult,
    doc: "Removes a device from the person's devices, on every environment of theirs: its links are cut at once, one that is off hears it when it is back, and the person is told which keys and sign-ins that computer held (§8.1).",
  }),
  devicePairBegin: defineMethod({
    name: "device.pair.begin", owner: "H", roles: ["app", "cli"], userOnly: true,
    chat: { action: "device.pair.begin" },
    params: Empty, result: PairingView,
    doc: "Shows a pairing code and QR for a device to join, without an account (§8.1).",
  }),
  devicePairJoin: defineMethod({
    name: "device.pair.join", owner: "H", roles: ["app", "cli"], userOnly: true,
    chat: { hand: "pairJoin" },
    params: z.object({ code: utf16(4096, 1) }), result: PairingView,
    doc: "Joins by code or QR. The joining app or terminal shows the returned name and words, asks nothing, and follows the confirm made on the environment that shows the code.",
  }),
  devicePairConfirm: defineMethod({
    name: "device.pair.confirm", owner: "H", roles: ["app", "cli"], userOnly: true, change: "sensitive",
    chat: NOT_A_SETTING.answer,
    params: z.object({ pairingId: utf16(128, 1), words: z.array(utf16(32)).length(4) }),
    result: ChangeResult,
    doc: "On the environment that shows the code: confirms the four words typed by the user's own terminal (no card), or, from an app that holds them, asks for the sealed add card the engine raises anyway (once per pairing). The app's door does not offer this call to pages.",
  }),
  devicePairCancel: defineMethod({
    name: "device.pair.cancel", owner: "H", roles: ["app", "cli"], userOnly: true,
    chat: { hand: "pairCancel" },
    params: z.object({ pairingId: utf16(128, 1) }), result: Ok,
    doc: "Cancels a pairing.",
  }),
  deviceRelayGet: defineMethod({
    name: "device.relay.get", owner: "H", roles: ["app", "cli"],
    params: Empty, result: RelayView,
    doc: "Which relay this computer's links use: n0's public relays by default, none, or the person's own relay server (§8.3).",
  }),
  deviceRelaySet: defineMethod({
    name: "device.relay.set", owner: "H", roles: ["app", "cli"], userOnly: true,
    chat: { action: "device.relay.set" },
    params: RelayView, result: RelayView,
    doc: "Chooses the relay (the setup guide's relay page, §8.3): `n0`, `off`, or `custom` with the relay server's `https://` address. The links use it at once; a relay sees which devices are online and how much they send, never what.",
  }),
  accountStatus: defineMethod({
    name: "account.status", owner: "H", roles: ["app", "cli", "remote"],
    params: z.object({ computer: ComputerName.optional() }), result: AccountView,
    doc: "The waifucave account this computer, or another of the person's environments (`computer`), is signed in with, if any (§8.1).",
  }),
  accountSignIn: defineMethod({
    name: "account.signIn", owner: "H", roles: ["app", "cli", "remote"], userOnly: true,
    chat: { hand: "accountSignIn" },
    params: z.object({ provider: z.enum(["email", "discord", "google"]), computer: ComputerName.optional() }),
    /** Asked from a phone, or for another environment, the page opens in the browser of the environment that signs in, and no address is told: it comes back there. */
    result: z.object({ url: z.string().url().optional(), opened: z.literal(true).optional() }),
    doc: "Starts a sign-in; the client opens the URL. For a phone the environment opens the page itself. Signing in is enough to add a device (§8.1).",
  }),
  accountSignOut: defineMethod({
    name: "account.signOut", owner: "H", roles: ["app", "cli", "remote"], userOnly: true,
    chat: { action: "account.signOut" },
    params: z.object({ computer: ComputerName.optional() }), result: Ok,
    doc: "Signs this computer, or another of the person's environments (`computer`), out of the account: it leaves the account's device list first, then its sign-in ends here.",
  }),
  accountDelete: defineMethod({
    /** The person only (the deletion lane, item 1): from an app the engine raises its sealed card naming what goes and
     *  what stays, and deletes on its yes alone; in their own terminal `confirm: true` and `typed: "DELETE"` are the
     *  CLI's own typed confirmation. Never a bot, an agent, a plugin, a phone, the web page or another computer: that is
     *  the engine's caller check, not the typing. */
    name: "account.delete", owner: "H", roles: ["app", "cli"], userOnly: true, change: "sensitive",
    chat: { action: "account.delete" },
    params: z.object({ confirm: z.literal(true).optional(), typed: utf16(16).optional() }),
    result: z.union([
      z.object({ applied: z.literal(true), pending: z.array(AccountDeletionStep).max(5) }),
      z.object({ applied: z.literal(false), card: CardId }),
    ]),
    doc: "Deletes the waifucave account: at waifucave the account's devices, push addresses, webhook keys and waiting webhooks, connection records and the sign-in itself; here the sign-in and the devices the account alone added. Conversations, bots, memory, settings and files stay. `pending` names what waifucave still confirms; it finishes on its own.",
  }),
  mainGet: defineMethod({
    name: "main.get", owner: "H", roles: ["app", "cli", "remote", "web"],
    params: Empty, result: z.object({ lease: LeaseView }),
    doc: "The main computer, the lease's holder and epoch, and the refresher.",
  }),
  mainSet: defineMethod({
    name: "main.set", owner: "H", roles: ["app", "cli", "remote"], userOnly: true, change: "sensitive",
    chat: { action: "main.set" },
    /** `step`: from the environment where the person was asked, to the chosen one: whether it can be (`applied` says so, and nothing is changed), then that they confirmed. */
    params: z.object({ device: DeviceId, step: z.enum(["check", "confirmed"]).optional() }), result: ChangeResult,
    doc: "Chooses the main computer, from any environment: one confirmation where the person asked, none on the chosen one. A new cloud computer becomes main only after the user confirms (§6.4).",
  }),
  mainHandOver: defineMethod({
    name: "main.handOver", owner: "H", roles: ["app", "cli"], userOnly: true,
    chat: NOT_A_SETTING.programs,
    params: Empty, result: z.object({ to: DeviceId.nullable() }),
    doc: "Releases the lease now so another computer takes the bots (Hand over and quit, a laptop's sleep; §3.1, §6.4).",
  }),
  clockStatus: defineMethod({
    name: "clock.status", owner: "H", roles: ["app", "cli"],
    params: Empty, result: ClockView,
    doc: "This device's shared-clock offset and accuracy (§6.4).",
  }),
  linkList: defineMethod({
    name: "link.list", owner: "H", roles: ["app", "cli"],
    params: Empty, result: z.object({ links: z.array(LinkView) }),
    doc: "This computer's links and their paths.",
  }),
  deviceAnswerKeySet: defineMethod({
    /** The app's main process hands the core the key it answers cards with (H-M1's ask; item 91): held apart from the
     *  core's link key, so plugin code can't sign with it where the OS allows. The core takes it only with the app's
     *  signature over `clover/answer-key/1\n<device>\n<publicKey>\n<held>` (`setOwnAnswerKey`), for a desktop. */
    /** The first key applies at once. Replacing one is a sensitive change (#179's review, check 2): other computers
     *  trust that key with their cards, so it ends in a sealed card (`{ applied: false, card }`). */
    name: "device.answerKey.set", owner: "H", roles: ["app"], userOnly: true,
    chat: NOT_A_SETTING.programs,
    params: z.object({
      publicKey: Base64Key, held: AnswerKeyHolder, alg: AnswerKeyAlg.optional(), signature: Base64Key,
      /** Replacing a key this desktop already holds: the current key's hand-over, its signature over
       *  `clover/answer-key-rotate/1\n<device>\n<from>\n<to>\n<at>` (`answerKeyRotateStatement`). The user's yes on a
       *  sealed change card bound to exactly this hand-over then applies it (`{ applied: false, card }` until then). */
      rotation: z.object({ from: Base64Key, at: Timestamp, signature: Base64Key }).optional(),
    }),
    result: ChangeResult,
    doc: "Registers this desktop's app-held answer key, proved by the app's own signature; replacing a held one takes the current key's hand-over and the user's yes on a card.",
  }),

  // Daemon to daemon, over the link.
  peerHello: defineMethod({
    name: "peer.hello", owner: "H", roles: ["peer"],
    /** `epochScope`: the lease record `epoch` counts in (`account`, `group:<id>`), so the peer compares like with like. */
    params: z.object({ protocolVersion: z.number().int(), device: DeviceId, epoch: z.number().int().nonnegative(), epochScope: utf16(128, 1).optional(), features: z.array(utf16(64)).max(64), connSeq: ConnSeq }),
    result: z.object({ protocolVersion: z.number().int(), device: DeviceId, epoch: z.number().int().nonnegative(), epochScope: utf16(128, 1).optional(), features: z.array(utf16(64)), connSeq: ConnSeq }),
    doc: "Opens a link's session: links negotiate a protocol version and support one release back (§14.2 item 22).",
  }),
  peerCall: defineMethod({
    name: "peer.call", owner: "H", roles: ["peer"],
    params: z.object({
      method: utf16(128, 1),
      params: z.unknown(),
      /** Whose call it is on the calling computer, for attribution only. The receiver decides who the caller is from
       *  the link (`from`, the authenticated peer device), never from this: a peer's `user` is the user on another
       *  device, never the user's own terminal here, and it never waives the fence. A `noSessions` method (a card's
       *  sealed fields) runs only for `as.kind === "user"`. The sender, when it lands, builds `as` from the caller the
       *  call started with, never defaulting it to `user`. */
      as: Caller,
      /** The allow list the receiver applies: a remote client's (`remote`) or the web page's shorter one (`web`), never
       *  another role's (`peerCallVerdict`). */
      role: z.enum(["remote", "web"]),
      /** The sending main's fencing token; the receiver refuses a stale one (`isStaleFence`). */
      fence: FencingToken.optional(),
      /** For a `userOnly` or `change` method: the user's signed answer, bound to this call, which the receiver
       *  verifies itself; without it the call is refused. */
      answer: SignedCardAnswer.optional(),
    }),
    result: z.object({ result: z.unknown() }),
    doc: "Runs a method on this computer for a caller on another one: a message to a bot that thinks here, a card's answer.",
  }),
  linkSessionDeliver: defineMethod({
    /** Lane H's bot relay, as a protocol method (H-M2's ask, D's review S2): another session's message, never the
     *  user's (a user's message comes only through `peer.session.send`, with its device's signature). The receiver
     *  takes it only from a paired computer running moss-core, and only as what it says it is; `computer` names the
     *  sending computer, which must be the link's own peer. */
    name: "link.session.deliver", owner: "H", roles: ["peer"],
    params: z.object({
      id: SessionId,
      /** The sending computer's tree name; the receiver refuses one that isn't the link's peer. */
      computer: ComputerName,
      /** The sender's id for this delivery, the same on every try (its outbox resends until the receiver answers): the
       *  receiver takes a delivery once, and answers a repeat with the first answer. Absent from an older sender. */
      deliveryId: DeliveryId.optional(),
      input: z.discriminatedUnion("from", [
        // `unasked`: the turn it was sent from goes back to a bot alone (`LINK_FEATURE_UNASKED`).
        // `outside`: it goes back to a message from outside (`LINK_FEATURE_OUTSIDE`).
        // `depth`: a MOSS from before 2026-12-29 counted there how many messages had gone without the person. Taken and not read; what goes out
        // says 0 (`inputForPeer`).
        z.strictObject({ from: z.literal("bot"), bot: BotId, session: SessionId, text: utf16(1_000_000), depth: z.number().int().nonnegative().max(1_000).optional(), summary: utf16(SEND_SUMMARY_MAX, 1).optional(), unasked: z.literal(true).optional(), outside: z.literal(true).optional() }),
        z.strictObject({ from: z.literal("agent"), agent: utf16(128, 1), text: utf16(1_000_000), depth: z.number().int().nonnegative().max(1_000).optional(), summary: utf16(SEND_SUMMARY_MAX, 1).optional(), unasked: z.literal(true).optional(), outside: z.literal(true).optional() }),
        /** Another session's `SendMessage` (§9.5): `session` is the sending session, which the receiver's own copy of it
         *  must say runs on the sending computer; the protocol's reach rule (`reachRefusal`) judges it there. */
        z.strictObject({ from: z.literal("session"), session: SessionId, text: utf16(1_000_000), depth: z.number().int().nonnegative().max(1_000).optional(), summary: utf16(SEND_SUMMARY_MAX, 1).optional(), unasked: z.literal(true).optional(), outside: z.literal(true).optional() }),
        /** The engine's own word to a session that runs on the receiving computer (a message it sent wasn't delivered):
         *  never the person's; it starts a turn as the engine's notice does. */
        z.strictObject({ from: z.literal("notice"), label: utf16(120, 1), text: utf16(1_000_000), approval: CommandApprovalNote.optional(), ping: PingWhen.optional() }),
        /** The engine's own note, which starts no turn (the person took over the session's browser tab): never a plugin's or a
         *  hook's. An older receiver refuses it, and the session hears the notice that follows. */
        z.strictObject({ from: z.literal("note"), label: utf16(120, 1), text: utf16(1_000_000), by: z.strictObject({ kind: z.literal("core") }) }),
        /** `notify`: the bot writes the result up itself; `at`: when the run ended; `note`: a plain line about its model. An older receiver
         *  refuses them, and the result is shown as it is instead (`#postRoutineResult`). */
        z.strictObject({
          from: z.literal("routine"), routine: utf16(128, 1), name: utf16(200), sideThread: SessionId, text: utf16(1_000_000), failed: z.boolean().optional(),
          notify: z.boolean().optional(), at: Timestamp.optional(), note: utf16(2_000).optional(), said: utf16(1_000_000).optional(), lately: utf16(4_000).optional(), unasked: z.literal(true).optional(),
        }),
        /** An agent's final report reaching its bot. */
        z.strictObject({
          from: z.literal("task-notification"), agent: utf16(128, 1), backend: utf16(128, 1),
          stopReason: z.enum(["end_turn", "refusal", "cancelled", "stopped", "stalled", "sign-in", "crashed", "error"]),
          text: utf16(1_000_000), said: utf16(1_000_000).optional(), transcript: utf16(4096), unasked: z.literal(true).optional(), outside: z.literal(true).optional(),
          usage: z.object({ inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative() }).optional(),
        }),
      ]),
    }),
    result: z.object({ disposition: z.enum(["turn", "interrupted", "folded", "queued", "note"]), seq: z.number().int().nonnegative() }),
    doc: "A bot's, an agent's, another session's or a routine's message, or an agent's final report, to a session that runs on this computer, from the computer that sent it.",
  }),
  linkSessionStop: defineMethod({
    /** `TaskStop` (or a session's end) asked on a computer that holds only a copy of the session: the computer running
     *  it stops it. Taken only from a paired computer running moss-core whose tree name is `computer`, and never for a
     *  bot's main conversation. */
    name: "link.session.stop", owner: "H", roles: ["peer"],
    params: z.object({
      id: SessionId,
      computer: ComputerName,
      /** The sender's id for this stop, the same on every try. */
      deliveryId: DeliveryId.optional(),
      reason: utf16(200).optional(),
      /** How many of the session's records the sender's copy held when the stop was asked: the receiver refuses the stop
       *  when the person wrote to the session after them (a stop that waited must not end what they went on with). */
      seenSeq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    }),
    result: z.object({ stopped: z.boolean() }),
    doc: "Stops a session that runs on this computer, asked by the computer that holds its copy.",
  }),
  linkAgentPlace: defineMethod({
    /** Choosing where a session starts, on another of the person's computers. Taken only from a paired computer running
     *  moss-core whose tree name is `computer`; what changes something there (a clone, a worktree) not while it is read only. */
    name: "link.agent.place", owner: "H", roles: ["peer"],
    params: z.object({ computer: ComputerName, call: z.enum(AGENT_PLACE_CALLS), params: z.record(z.string(), z.unknown()) }),
    result: z.object({ result: z.unknown() }),
    doc: "Answers a question about where a session could start, or makes its clone or worktree, for the person on another of their computers.",
  }),
  linkLibrary: defineMethod({
    /** The files the library keeps, between the person's environments. Taken only from a paired computer running moss-core whose tree name
     *  is `computer`. */
    name: LIBRARY_LINK, owner: "H", roles: ["peer"],
    params: z.object({ computer: ComputerName, call: z.enum(LIBRARY_LINK_CALLS), params: z.record(z.string(), z.unknown()) }),
    result: z.object({ result: z.unknown() }),
    doc: "Hands the library's kept files on to the main environment, and answers what another environment asks about one.",
  }),
  linkRoutines: defineMethod({
    /** Taken only from a paired computer running moss-core whose tree name is `computer`. */
    name: "link.routines", owner: "H", roles: ["peer"],
    params: z.object({ computer: ComputerName, /** Take this one. */ take: HandedRoutine.optional(), /** Whether this one arrived. */ has: z.object({ id: utf16(128, 1), at: Timestamp }).optional() }),
    result: z.object({ yes: z.boolean() }),
    doc: "Hands a bot's routine to the main environment, which takes it by its id, once.",
  }),
  linkSessionWork: defineMethod({
    /** A coding session's folder is on the computer that runs it: the person's read or press on another of their computers
     *  is answered there. Taken only from a paired computer running moss-core whose tree name is `computer`, for a session
     *  that runs on the receiver. */
    name: "link.session.work", owner: "H", roles: ["peer"],
    params: z.object({
      id: SessionId,
      computer: ComputerName,
      call: z.enum(SESSION_WORK_CALLS),
      /** The named method's own params, checked again there with its own schema. */
      params: z.record(z.string(), z.unknown()),
      /** The person looks from a phone: the answer is held to what a phone may read. */
      phone: z.boolean().optional(),
      /** Of a session the asking computer keeps and only its agent runs on the receiver (`agent.start` on another computer),
       *  which therefore has no session of its own to look up: what the answer needs of it. */
      kept: z.object({
        kind: z.enum(["coding", "agent"]),
        root: TreePath,
        /** A turn of it runs now. */
        running: z.boolean(),
        startedAt: Timestamp,
        title: utf16(200).optional(),
        /** The branches its turns ended on, as the receiver told them before. */
        branches: z.array(utf16(256, 1)).max(SESSION_WORK_BRANCHES_MAX),
        /** The pull requests its agent made itself, as the keeper found them. */
        linked: z.array(utf16(500, 1)).max(50).optional(),
      }).optional(),
    }),
    /** `branches`: of a kept session, the branches its turns ended on, for the keeper to keep. */
    result: z.object({ result: z.unknown(), branches: z.array(utf16(256, 1)).max(SESSION_WORK_BRANCHES_MAX).optional() }),
    doc: "Answers one of a coding session's folder calls (its changes, branches, pull request, tasks) for the person on another of their computers.",
  }),
  linkSessionWorkChanged: defineMethod({
    name: "link.session.workChanged", owner: "H", roles: ["peer"],
    params: z.object({ computer: ComputerName, sessions: z.array(z.object({ id: SessionId, work: SessionWork, branches: z.array(utf16(256, 1)).max(SESSION_WORK_BRANCHES_MAX).optional() })).max(500) }),
    result: Ok,
    doc: "The branch, counts and pull requests of sessions the sending computer runs, as they change: what the receiver's copies of those sessions show.",
  }),
  peerSessionDeliver: defineMethod({
    name: "peer.session.send", owner: "D", roles: ["peer"],
    params: z.object({
      id: SessionId,
      /** The message as its device sent it, with its `signature` when the device has an answer key. */
      message: UserMessageInput,
      /** The device the user sent it from, whose signature the receiver checks (`message.signature`). */
      device: DeviceId,
      /** The relaying computer's stamp, in shared time; the receiver clamps it to its own clock (`clampSentAt`). */
      sentAt: Timestamp,
      /** The person said it aloud in a talk at the relaying computer (`talk.open`): facts for the agent beside the message, as `UserMessageStamp` has them.
       *  An older MOSS leaves them out. */
      spoken: SpokenWords.optional(),
    }),
    result: z.object({ seq: z.number().int().nonnegative() }),
    doc: "A user's message from another device, for a session that runs here: a bot's conversation that thinks here, or an agent or a coding session (§6.4). The receiver verifies the sending device's signature over the session, message id, message hash and send time; without a good one the turn it starts isn't the user's (review N3).",
  }),
  syncHeads: defineMethod({
    name: "sync.heads", owner: "H", roles: ["peer"],
    params: z.object({ streams: z.array(SyncStream).max(10_000).optional() }),
    result: z.object({ heads: z.record(z.string(), z.object({ seq: z.number().int().nonnegative(), epoch: z.number().int().nonnegative() })) }),
    doc: "The last entry of each stream this computer holds.",
  }),
  syncPull: defineMethod({
    name: "sync.pull", owner: "H", roles: ["peer"],
    params: z.object({ stream: SyncStream, after: z.number().int().min(-1), limit: z.number().int().min(1).max(10_000) }),
    result: z.object({ entries: z.array(SyncEntry), more: z.boolean() }),
    doc: "Entries of a stream after a seq.",
  }),
  syncPush: defineMethod({
    name: "sync.push", owner: "H", roles: ["peer"],
    params: z.object({ stream: SyncStream, base: z.number().int().min(-1), entries: z.array(SyncEntry).max(10_000) }),
    result: z.union([z.object({ ok: z.literal(true), head: z.number().int() }), z.object({ ok: z.literal(false), reason: z.enum(["stale_base", "not_writer", "refused"]) })]),
    doc: "Appends entries; a stale base is refused, as the inherited phone sync refuses one (`ipc/sync.ts`). An entry that grants something (`PEER_STREAM_GRANTS`) waits for this computer's own card or a bound signed answer (review N7).",
  }),
} as const;

export const DeviceChangedEvent = coreEvent("device_changed", { device: DeviceView });
export const DeviceRemovedEvent = coreEvent("device_removed", { id: DeviceId, revoked: z.boolean() });
export const LeaseChangedEvent = coreEvent("lease_changed", { lease: LeaseView });
export const LinkChangedEvent = coreEvent("link_changed", { link: LinkView });
/** Why a pairing with an environment that was removed didn't go on: `reason` in `pairing_changed`, and what `device.pair.begin` and `join` are refused with.
 *  Settings says each in the person's language. */
export const PAIRING_NEW_KEY = "This environment was removed from your devices. MOSS restarts here once to give it a new key. Then pair it again.";
export const PAIRING_REMOVED_THERE = "The other environment says that this one was removed, but this one still has devices or is signed in. Leave your devices and sign out here first, then pair it again.";
export const PAIRING_OTHER_REMOVED = "The other environment was removed from your devices. It gets a new key by itself once it hears of that. Then show a new code there.";

/** Which of the three `reason` is, for a page that says it in the person's language. */
export function pairingRemovalOf(reason: string): "newKey" | "removedThere" | "otherRemoved" | undefined {
  return reason.includes(PAIRING_NEW_KEY) ? "newKey" : reason.includes(PAIRING_REMOVED_THERE) ? "removedThere" : reason.includes(PAIRING_OTHER_REMOVED) ? "otherRemoved" : undefined;
}

export const PairingChangedEvent = coreEvent("pairing_changed", {
  pairingId: utf16(128, 1),
  step: z.enum(["waiting", "words", "card", "done", "failed", "expired"]),
  /** The four words to compare. Only the person's own terminal (a `cli` connection that calls as the user, never a CLI a bot's or
   *  an agent's session runs) ever gets them: an app or a plugin's page sees the step only, and the words are drawn by the engine in the add card's sealed frame (`TERMINAL_ONLY_FIELDS`, §5.5). */
  words: z.array(utf16(32)).length(4).optional(),
  /** The name the other device gave itself, from the step where it is known (shown as text, never trusted). */
  peerName: utf16(63).optional(),
  /** In words the person reads, never the other device's own text. On `failed`: why the pairing ended. On `expired`: absent (the code's
   *  expiry came, which the engine's timer ends at that time, whatever step the pairing had reached). On `waiting`: a device tried to
   *  join and was turned away over its name, kind or system; the code still works for the right device. */
  reason: Text.optional(),
});
export const AccountChangedEvent = coreEvent("account_changed", { account: AccountView });

export const DEVICES_EVENTS = {
  deviceChanged: defineEvent({
    type: "device_changed", owner: "H", roles: ["app", "cli", "remote", "layer"], capability: "devices.read", schema: DeviceChangedEvent,
    fixture: {
      type: "device_changed", ts: 1781270000000,
      device: { id: "k3x9a7mq2c4d8e1f5g6h0j2k4m6n8p0r", name: "Laptop1", kind: "desktop", os: "macos", runsCore: true, computer: "Laptop1", hasDisplay: true, online: true, link: { peer: "k3x9a7mq2c4d8e1f5g6h0j2k4m6n8p0r", up: true, path: "lan", rttMs: 2.4 }, isThis: false, isMain: false, addedAt: 1781200000000 },
    },
    doc: "A device was added or changed, or came online or went offline.",
  }),
  deviceRemoved: defineEvent({
    type: "device_removed", owner: "H", roles: ["app", "cli", "remote", "layer"], capability: "devices.read", schema: DeviceRemovedEvent,
    fixture: { type: "device_removed", ts: 1781270000000, id: "k3x9a7mq2c4d8e1f5g6h0j2k4m6n8p0r", revoked: true },
    doc: "A device was revoked or removed.",
  }),
  leaseChanged: defineEvent({
    type: "lease_changed", owner: "H", roles: ["app", "cli", "remote", "web"], schema: LeaseChangedEvent,
    fixture: { type: "lease_changed", ts: 1781270000000, lease: { main: "m4p0studio7c2d9e1f3a5b7c9d1e3f5a", holder: "m4p0studio7c2d9e1f3a5b7c9d1e3f5a", epoch: 4, expiresAt: 1781270030000, refresher: "m4p0studio7c2d9e1f3a5b7c9d1e3f5a", state: "held" } },
    doc: "The main computer, the lease's holder, its epoch or the refresher changed.",
  }),
  linkChanged: defineEvent({
    type: "link_changed", owner: "H", roles: ["app", "cli"], schema: LinkChangedEvent,
    fixture: { type: "link_changed", ts: 1781270000000, link: { peer: "k3x9a7mq2c4d8e1f5g6h0j2k4m6n8p0r", up: true, path: "relay", relay: "moss/relay-n0", rttMs: 48 } },
    doc: "A link came up, went down or changed path.",
  }),
  pairingChanged: defineEvent({
    // `layer`: a plugin's part that holds `devices.manage` (Settings' Devices page) hears the steps of the pairings on this
    // computer and the other device's name, never the four words: those go to the person's own terminal alone (a CLI that calls as the user, not one a session runs), and everyone else
    // compares them on the engine's sealed add card. No other plugin hears it (`capability`).
    type: "pairing_changed", owner: "H", roles: ["app", "cli", "layer"], capability: "devices.manage", schema: PairingChangedEvent,
    fixture: { type: "pairing_changed", ts: 1781270000000, pairingId: "pair_1", step: "words", words: ["maple", "orbit", "velvet", "canyon"] },
    doc: "A pairing moved on.",
  }),
  accountChanged: defineEvent({
    type: "account_changed", owner: "H", roles: ["app", "cli", "remote"], schema: AccountChangedEvent,
    fixture: { type: "account_changed", ts: 1781270000000, account: { signedIn: true, provider: "discord", user: { id: "u_1", name: "me" } } },
    doc: "The account was signed in or out.",
  }),
} as const;
