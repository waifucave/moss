import { t, usage } from "./words";
// `moss device` (lane XC, step 5): pairing a computer from the user's own terminal, so a computer with only the engine
// (a server after `moss-core server install`) can be paired by a person. It speaks to the running daemon as the `cli`
// role with this run's harness token, over the doors the engine already serves to that role:
//
//   moss device pair                 begins a pairing here: prints the code (when the engine has one) and what the other
//                                     device can paste to join (the QR's payload, as text); then the four words, which
//                                     the person TYPES to confirm (`device.pair.confirm`, which checks them)
//   moss device pair --join          joins another device's pairing: it asks for the code or the pasted payload (never
//                                     on the command line: the payload holds the pairing's secret, and argv is seen by
//                                     `ps` and kept in shell history). Then it asks nothing: it says which environment it
//                                     joins, shows the same four words and waits for the confirm there; Ctrl+C cancels
//   moss device list                 the paired devices (`device.list`)
//   moss device revoke <name>        removes one from the person's devices, everywhere (`device.revoke`), after a y/N question
//   moss device leave                this environment leaves them (`device.leave`), after a y/N question
//   moss device add-back <name>      adds back a device this environment alone had removed (`device.addBack`), after a y/N question
//   moss device main                 which computer is the main one now (`main.get`)
//   moss device main set <name>      makes a computer the main one (`main.set`), after a y/N question: this computer at once
//                                     (the person's own terminal), another one too, or on its own card where it runs an older MOSS. The way
//                                     back after a main computer restarts with its peer off (lane XC 5c)
//   moss device folders              the folders here (Windows) another computer's command left more in than MOSS could
//                                     check (`computer.peerFolders`): no command from another computer gets them again
//                                     until the person has looked
//   moss device folders clear <folder>  one of them, looked at, leaves that list (`computer.peerFolders.clear`), after a
//                                     y/N question
//   moss device key reset <program>  a program here whose answer key was lost may register a new one
//                                     (`device.programKey.reset`): its card, or a 10-minute window where nothing else
//                                     of the person's could answer that card
//
// One confirm, on the environment that shows the code. There it is never a yes/no for the words, never made on its own, and
// no flag skips them: the words are the check that the two devices are each other and not someone in between, and only
// typing them proves the person compared them. With no terminal to type in, nothing is begun or joined. A wrong word
// cancels the pairing.

/** One held connection to the daemon, as the CLI: requests, and the events it is sent. */
export interface DeviceConn {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  /** Each `core.event`'s event, as it comes. */
  onEvent(fn: (event: Record<string, unknown>) => void): void;
  close(): void;
}

export interface DeviceIo {
  print(line: string): void;
  /** A line the person types; undefined: no terminal to type in. */
  ask?(question: string): Promise<string | undefined>;
  /** Calls `stop` when the person interrupts the command (Ctrl+C, the terminal closed); the answer takes it off again. */
  onStop?(stop: () => void): () => void;
  /** How long a pairing waits for the other device's step (default 10 minutes, the code's own life). */
  waitMs?: number;
}

export interface CliRun { code: number; output: string }

export const DEVICE_USAGE = usage("moss device pair [--join] | list | revoke <name> | leave | add-back <name> | rename <name> <new-name> | relay get | relay set n0|off | relay set custom <https-url> | main [set <name>] | folders [clear <folder>] | key reset <moss|code|host>");

/** The verbs of `moss device`, the ones the usage names: anything else gets the usage before the engine is asked. */
export const DEVICE_VERBS: readonly string[] = ["pair", "list", "revoke", "leave", "add-back", "rename", "relay", "main", "folders", "key"];

type PairingEvent = { pairingId?: string; step?: string; words?: string[]; peerName?: string; reason?: string };
type PairingView = { pairingId: string; code?: string; qr?: string; words?: string[]; peerName?: string };
type Device = { id: string; name: string; isThis?: boolean; kind?: string; runsCore?: boolean; isMain?: boolean; online?: boolean };

/** The words as typed, folded: spaces, commas or dashes between them, any letter case. */
export function typedWords(line: string): string[] {
  return line.trim().toLowerCase().split(/[\s,;-]+/).filter((w) => w !== "");
}

/** Plain text of another device's own words (its name, a reason): no control characters, one line, clamped. */
function plain(s: unknown, n = 80): string {
  const text = String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]+/g, " ").trim();
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
}

export async function runDevice(args: readonly string[], conn: DeviceConn, io: DeviceIo): Promise<CliRun> {
  const [sub, ...rest] = args;
  try {
    if (sub === "list") {
      const { devices, removedHere, unconfirmed } = await conn.request<{ devices: Device[]; removedHere?: Device[]; unconfirmed?: Device[] }>("device.list", {});
      const line = (d: Device, more = ""): string => `${plain(d.name)}${d.isThis === true ? t("cli.device.here") : ""}${d.kind ? `  ${plain(d.kind, 20)}` : ""}${d.isMain === true ? `  ${t("cli.device.main")}` : ""}${more}`;
      const lines = [...devices.map((d) => line(d)), ...(removedHere ?? []).map((d) => line(d, `  ${t("cli.device.removedHere")}`)),
        ...(unconfirmed ?? []).map((d) => line(d, `  ${t("cli.device.unconfirmed")}`))];
      return { code: 0, output: lines.length === 0 ? t("cli.device.none") : lines.join("\n") };
    }
    if (sub === "relay") {
      const [verb, mode, url] = rest;
      const get = verb === "get" && rest.length === 1;
      if (!get && !(verb === "set" && (mode === "custom" ? rest.length === 3 : (mode === "n0" || mode === "off") && rest.length === 2)))
        return { code: 2, output: DEVICE_USAGE };
      const relay = await conn.request<{ mode: string; url?: string }>(get ? "device.relay.get" : "device.relay.set",
        get ? {} : mode === "custom" ? { mode, url } : { mode });
      return { code: 0, output: relay.url ? `${relay.mode} ${plain(relay.url, 2048)}` : relay.mode };
    }
    if (sub === "revoke" || sub === "rename") {
      const name = rest[0];
      if (name === undefined || rest.length !== (sub === "rename" ? 2 : 1)) return { code: 2, output: DEVICE_USAGE };
      const { devices, unconfirmed } = await conn.request<{ devices: Device[]; unconfirmed?: Device[] }>("device.list", {});
      const named = [...devices, ...(sub === "revoke" ? unconfirmed ?? [] : [])].filter((x) => x.name === name);
      if (named.length === 0) return { code: 1, output: t("cli.device.unknown", { name: plain(name) }) };
      // Two of one name: which one is meant isn't said, so none is removed.
      if (named.length > 1) return { code: 1, output: t("cli.device.sameNameList", { count: named.length, name: plain(name), devices: named.map((x) => `${plain(x.kind ?? "device", 20)} ${plain(x.id, 40)}`).join(", ") }) };
      const d = named[0]!;
      if (sub === "rename") {
        const result = await conn.request<{ applied: boolean }>("device.rename", { id: d.id, name: rest[1] });
        return { code: 0, output: result.applied ? t("cli.device.renamed", { name: plain(name), to: plain(rest[1]) }) : t("cli.device.confirmRename") };
      }
      if (d.isThis === true) return { code: 1, output: t("cli.device.isThis") };
      const answer = io.ask === undefined ? undefined : await io.ask(t("cli.device.askRemove", { name: plain(d.name) }));
      if (answer === undefined || !/^y(es)?$/i.test(answer.trim())) return { code: 1, output: t("cli.device.notRemoved") };
      const r = await conn.request<{ applied?: boolean; card?: string }>("device.revoke", { id: d.id });
      if (r?.applied === false) return { code: 0, output: t("cli.device.removeWaits", { name: plain(d.name) }) };
      const away = d.runsCore === true && d.online === false;
      return { code: 0, output: `${t("cli.device.removed", { name: plain(d.name) })}${away ? `\n${t("cli.device.wasOff")}` : ""}` };
    }
    if (sub === "leave") {
      if (rest.length > 0) return { code: 2, output: DEVICE_USAGE };
      const answer = io.ask === undefined ? undefined : await io.ask(t("cli.device.askLeave"));
      if (answer === undefined || !/^y(es)?$/i.test(answer.trim())) return { code: 1, output: t("cli.device.nothingChanged") };
      const r = await conn.request<{ applied?: boolean }>("device.leave", {});
      return { code: 0, output: r?.applied === false ? t("cli.device.leaveWaits") : t("cli.device.left") };
    }
    if (sub === "add-back") {
      const name = rest[0];
      if (name === undefined || rest.length !== 1) return { code: 2, output: DEVICE_USAGE };
      const { removedHere } = await conn.request<{ removedHere?: Device[] }>("device.list", {});
      const named = (removedHere ?? []).filter((x) => x.name === name);
      if (named.length !== 1) return { code: 1, output: named.length === 0 ? t("cli.device.noneRemovedHere", { name: plain(name) }) : t("cli.device.sameName", { count: named.length, name: plain(name) }) };
      const answer = io.ask === undefined ? undefined : await io.ask(t("cli.device.askAddBack", { name: plain(name) }));
      if (answer === undefined || !/^y(es)?$/i.test(answer.trim())) return { code: 1, output: t("cli.device.notAdded") };
      const r = await conn.request<{ applied?: boolean }>("device.addBack", { id: named[0]!.id });
      return { code: 0, output: r?.applied === false ? t("cli.device.addWaits", { name: plain(name) }) : t("cli.device.addedBack", { name: plain(name) }) };
    }
    if (sub === "main") return await main(rest, conn, io);
    if (sub === "folders") {
      // Lane PW: the folders here another computer's command left unchecked (a Windows holder's list), and clearing one.
      if (rest.length === 0) {
        const r = await conn.request<{ unchecked: { path: string; why: string; at: number }[]; readable: boolean }>("computer.peerFolders", {});
        if (!r.readable) return { code: 1, output: t("cli.device.foldersUnreadable") };
        if (r.unchecked.length === 0) return { code: 0, output: t("cli.device.foldersNone") };
        return { code: 0, output: r.unchecked.map((u) => `${plain(u.path, 300)}\n  ${plain(u.why, 300)}`).join("\n") };
      }
      if (rest[0] !== "clear" || rest.length !== 2) return { code: 2, output: DEVICE_USAGE };
      const folder = rest[1]!;
      const answer = io.ask === undefined ? undefined : await io.ask(t("cli.device.askFolder", { folder: plain(folder, 300) }));
      if (answer === undefined || !/^y(es)?$/i.test(answer.trim())) return { code: 1, output: t("cli.device.notCleared") };
      const r = await conn.request<{ cleared: boolean }>("computer.peerFolders.clear", { path: folder });
      return r.cleared ? { code: 0, output: t("cli.device.cleared", { folder: plain(folder, 300) }) } : { code: 1, output: t("cli.device.notListed", { folder: plain(folder, 300) }) };
    }
    if (sub === "pair") return await pair(rest, conn, io);
    if (sub === "key") {
      // `moss device key reset <program>` (lane XC, xc-6b): a program here whose answer key was lost (reinstalled, its
      // data cleared) may register a new one. Only the person's own terminal is taken (the CLI caller check).
      const [verb, program] = rest;
      const name = program === "moss" ? "MOSS" : program === "code" ? "MOSS Code" : program === "host" ? t("cli.device.helper") : undefined;
      if (verb !== "reset" || name === undefined || rest.length !== 2) return { code: 2, output: DEVICE_USAGE };
      const r = await conn.request<{ opened?: true; accepted?: true; card?: string; none?: true }>("device.programKey.reset", { program });
      if (r.none === true) return { code: 0, output: t("cli.device.keyNone", { name }) };
      if (r.accepted === true) return { code: 0, output: t("cli.device.keyAccepted", { name }) };
      if (r.opened === true) return { code: 0, output: t("cli.device.keyOpen", { name }) };
      return { code: 0, output: t("cli.device.keyWaits", { name }) };
    }
    return { code: 2, output: DEVICE_USAGE };
  } catch (e) {
    return { code: 1, output: plain(e instanceof Error ? e.message : String(e), 500) };
  } finally {
    conn.close();
  }
}

/** `moss device main [set <name>]`: which computer is the main one, or the person's choice of one. */
async function main(rest: readonly string[], conn: DeviceConn, io: DeviceIo): Promise<CliRun> {
  const { devices } = await conn.request<{ devices: Device[] }>("device.list", {});
  if (rest.length === 0) {
    const { lease } = await conn.request<{ lease: { main?: string | null; holder?: string | null } }>("main.get", {});
    const holder = lease?.holder ?? null;
    const chosen = lease?.main ?? null;
    const nameOf = (id: string): string => {
      const d = devices.find((x) => x.id === id);
      return d === undefined ? t("cli.device.stranger") : `${plain(d.name)}${d.isThis === true ? t("cli.device.here") : ""}`;
    };
    // No one chosen and no one holding: a single computer, or none picked yet.
    if (holder === null && chosen === null) return { code: 0, output: t("cli.device.noMain") };
    // A main is chosen but no one holds the lease now (an outage): name it, and say it can't be confirmed.
    if (holder === null && chosen !== null) {
      const here = devices.find((x) => x.id === chosen)?.isThis === true;
      return { code: 0, output: t(here ? "cli.device.mainUnconfirmed" : "cli.device.mainAway", { name: nameOf(chosen) }) };
    }
    if (holder !== null && chosen !== null && holder !== chosen) return { code: 0, output: t("cli.device.mainStandIn", { name: nameOf(chosen), other: nameOf(holder) }) };
    const d = devices.find((x) => x.id === holder);
    return { code: 0, output: d === undefined ? t("cli.device.mainStranger") : t("cli.device.mainIs", { name: nameOf(holder!) }) };
  }
  if (rest[0] !== "set" || rest.length !== 2) return { code: 2, output: DEVICE_USAGE };
  const name = rest[1]!;
  const named = devices.filter((x) => x.name === name);
  if (named.length === 0) return { code: 1, output: t("cli.device.unknown", { name: plain(name) }) };
  if (named.length > 1) return { code: 1, output: t("cli.device.sameNameFirst", { count: named.length, name: plain(name) }) };
  const d = named[0]!;
  if (d.runsCore !== true) return { code: 1, output: t("cli.device.cantRun", { name: plain(d.name) }) };
  const answer = io.ask === undefined ? undefined : await io.ask(t("cli.device.askMain", { name: plain(d.name) }));
  if (answer === undefined || !/^y(es)?$/i.test(answer.trim())) return { code: 1, output: t("cli.device.notChanged") };
  const r = await conn.request<{ applied?: boolean; card?: unknown }>("main.set", { device: d.id });
  if (r?.applied === false) return { code: 0, output: t("cli.device.mainWaits", { name: plain(d.name) }) };
  return { code: 0, output: t("cli.device.mainNow", { name: plain(d.name) }) };
}

async function pair(rest: readonly string[], conn: DeviceConn, io: DeviceIo): Promise<CliRun> {
  if (rest.length > 1 || (rest.length === 1 && rest[0] !== "--join")) return { code: 2, output: DEVICE_USAGE };
  const joins = rest[0] === "--join";
  if (io.ask === undefined) return { code: 1, output: joins ? t("cli.device.joinTerminal") : t("cli.device.pairTerminal") };
  let code: string | undefined;
  if (joins) {
    const pasted = (await io.ask(t("cli.device.pairPaste")))?.trim();
    if (pasted === undefined || pasted === "") return { code: 1, output: t("cli.device.pairNoCode") };
    code = pasted;
  }
  const events: PairingEvent[] = [];
  let wake = () => {};
  conn.onEvent((ev) => {
    if (ev["type"] !== "pairing_changed") return;
    events.push(ev as PairingEvent);
    wake();
  });
  await conn.request("events.subscribe", { areas: ["devices"] });
  const waitMs = io.waitMs ?? 10 * 60_000;
  const next = async (id: string, steps: readonly string[]): Promise<PairingEvent> => {
    const end = Date.now() + waitMs;
    for (;;) {
      const got = events.find((e) => e.pairingId === id && e.step !== undefined && steps.includes(e.step));
      if (got !== undefined) return got;
      const left = end - Date.now();
      if (left <= 0) throw new Error(t("cli.device.pairNoAnswer"));
      await new Promise<void>((r) => { wake = r; setTimeout(r, Math.min(left, 1_000)); });
    }
  };
  const ended = (ev: PairingEvent): string => ev.step === "expired" ? t("cli.device.pairExpired") : t("cli.device.pairEnded", { reason: plain(ev.reason ?? t("cli.device.noReason"), 200) });
  if (code !== undefined) return await join(code);
  const view = await conn.request<PairingView>("device.pair.begin", {});
  if (view.code !== undefined) io.print(t("cli.device.pairCode", { code: view.code }));
  if (view.qr !== undefined) io.print(t("cli.device.pairJoin", { line: view.qr }));
  io.print(t("cli.device.pairWaiting"));
  const id = view.pairingId;
  const cancel = async () => { await conn.request("device.pair.cancel", { pairingId: id }).catch(() => undefined); };
  let words = view.words;
  if (words === undefined) {
    const ev = await next(id, ["words", "failed", "expired"]);
    if (ev.step !== "words" || ev.words === undefined) return { code: 1, output: ev.step === "expired" ? t("cli.device.pairCodeExpired") : t("cli.device.pairEnded", { reason: plain(ev.reason ?? t("cli.device.noReason"), 200) }) };
    words = ev.words;
    if (ev.peerName !== undefined) io.print(t("cli.device.pairPeer", { name: plain(ev.peerName) }));
  }
  io.print(t("cli.device.pairWords", { words: words.join(" ") }));
  const typed = await io.ask(t("cli.device.pairType"));
  if (typed === undefined || typedWords(typed).join(" ") !== words.map((w) => w.toLowerCase()).join(" ")) {
    await cancel();
    return { code: 1, output: t("cli.device.pairMismatch") };
  }
  await conn.request("device.pair.confirm", { pairingId: id, words: typedWords(typed) });
  const end = await next(id, ["done", "failed", "expired"]);
  return end.step === "done" ? { code: 0, output: t("cli.device.paired") } : { code: 1, output: ended(end) };

  /** The side that joins: nothing is asked here. The person compares the words and confirms on the environment that shows the code. */
  async function join(theirs: string): Promise<CliRun> {
    // Heard from before the dialling on: an interrupted command never leaves the engine joining by itself.
    let stop = () => {};
    const stopped = new Promise<"stopped">((r) => { stop = () => r("stopped"); });
    const off = io.onStop?.(stop);
    let joined: PairingView | undefined;
    const cancelIt = async () => joined !== undefined && await conn.request("device.pair.cancel", { pairingId: joined.pairingId }).then(() => true, () => false);
    try {
      joined = await conn.request<PairingView>("device.pair.join", { code: theirs });
      const { pairingId, words, peerName } = joined;
      // Only the engine that follows the host's approval returns the host
      // name to a terminal. Older engines wait for another local decision.
      if (peerName === undefined) {
        await cancelIt();
        return { code: 1, output: t("cli.device.joinRestart") };
      }
      const name = plain(peerName);
      io.print(t("cli.device.joining", { name }));
      if (words !== undefined) io.print(t("cli.device.joinWords", { words: words.join(" ") }));
      io.print(t("cli.device.joinWait", { name }));
      const over = next(pairingId, ["done", "failed", "expired"]);
      over.catch(() => undefined);
      const first = await Promise.race([stopped, over]);
      if (first !== "stopped") return first.step === "done" ? { code: 0, output: t("cli.device.paired") } : { code: 1, output: ended(first) };
      const acknowledged = await cancelIt();
      // A slow save can outlast the RPC. The original subscription still
      // carries its result. A lost connection cannot establish cancellation.
      const end = events.find((e) => e.pairingId === pairingId && (e.step === "done" || e.step === "failed" || e.step === "expired"))
        ?? (acknowledged ? undefined : await over.catch(() => undefined));
      if (end?.step === "done") return { code: 0, output: t("cli.device.joinAlready") };
      if (end !== undefined) return { code: 1, output: ended(end) };
      if (!acknowledged) return { code: 1, output: t("cli.device.joinUnknown") };
      return { code: 1, output: t("cli.device.joinCancelled") };
    } catch (e) {
      await cancelIt();
      throw e;
    } finally {
      off?.();
    }
  }
}

export async function openDeviceConn(endpoint: string, token: string): Promise<DeviceConn> {
  const { openCliConnection } = await import("./v1-connection");
  return openCliConnection(endpoint, token, "moss-device");
}
