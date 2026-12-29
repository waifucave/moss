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

export const DEVICE_USAGE = "usage: moss device pair [--join] | list | revoke <name> | leave | add-back <name> | rename <name> <new-name> | relay get | relay set n0|off | relay set custom <https-url> | main [set <name>] | folders [clear <folder>] | key reset <moss|code|host>";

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
  const t = String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

export async function runDevice(args: readonly string[], conn: DeviceConn, io: DeviceIo): Promise<CliRun> {
  const [sub, ...rest] = args;
  try {
    if (sub === "list") {
      const { devices, removedHere, unconfirmed } = await conn.request<{ devices: Device[]; removedHere?: Device[]; unconfirmed?: Device[] }>("device.list", {});
      const line = (d: Device, more = ""): string => `${plain(d.name)}${d.isThis === true ? " (this environment)" : ""}${d.kind ? `  ${plain(d.kind, 20)}` : ""}${d.isMain === true ? "  main" : ""}${more}`;
      const lines = [...devices.map((d) => line(d)), ...(removedHere ?? []).map((d) => line(d, "  removed here")),
        ...(unconfirmed ?? []).map((d) => line(d, "  not confirmed, so it isn't let in: pair it again, or `moss device revoke`"))];
      return { code: 0, output: lines.length === 0 ? "no devices" : lines.join("\n") };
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
      if (named.length === 0) return { code: 1, output: `no paired device is named ${plain(name)}` };
      // Two of one name: which one is meant isn't said, so none is removed.
      if (named.length > 1) return { code: 1, output: `${named.length} devices are named ${plain(name)}: rename one first (${named.map((x) => `${plain(x.kind ?? "device", 20)} ${plain(x.id, 40)}`).join(", ")})` };
      const d = named[0]!;
      if (sub === "rename") {
        const result = await conn.request<{ applied: boolean }>("device.rename", { id: d.id, name: rest[1] });
        return { code: 0, output: result.applied ? `renamed ${plain(name)} to ${plain(rest[1])}` : "Confirm the rename in MOSS." };
      }
      if (d.isThis === true) return { code: 1, output: "that is this environment" };
      const answer = io.ask === undefined ? undefined : await io.ask(`Remove ${plain(d.name)} from your devices? [y/N] `);
      if (answer === undefined || !/^y(es)?$/i.test(answer.trim())) return { code: 1, output: "not removed" };
      const r = await conn.request<{ applied?: boolean; card?: string }>("device.revoke", { id: d.id });
      if (r?.applied === false) return { code: 0, output: `removing ${plain(d.name)} waits for your OK on its card (in the app, or on a paired device)` };
      const away = d.runsCore === true && d.online === false;
      return { code: 0, output: `removed ${plain(d.name)}${away ? "\nIt was off: it deletes its copies of your keys when it is next online. If you lost it, change your keys at their providers." : ""}` };
    }
    if (sub === "leave") {
      if (rest.length > 0) return { code: 2, output: DEVICE_USAGE };
      const answer = io.ask === undefined ? undefined : await io.ask("Leave your devices? This environment is alone at once; the others list it until they hear of it. [y/N] ");
      if (answer === undefined || !/^y(es)?$/i.test(answer.trim())) return { code: 1, output: "nothing changed" };
      const r = await conn.request<{ applied?: boolean }>("device.leave", {});
      return { code: 0, output: r?.applied === false ? "leaving waits for your OK on its card, in the app" : "this environment left your devices" };
    }
    if (sub === "add-back") {
      const name = rest[0];
      if (name === undefined || rest.length !== 1) return { code: 2, output: DEVICE_USAGE };
      const { removedHere } = await conn.request<{ removedHere?: Device[] }>("device.list", {});
      const named = (removedHere ?? []).filter((x) => x.name === name);
      if (named.length !== 1) return { code: 1, output: named.length === 0 ? `no device named ${plain(name)} was removed here alone` : `${named.length} devices are named ${plain(name)}` };
      const answer = io.ask === undefined ? undefined : await io.ask(`Add ${plain(name)} back? [y/N] `);
      if (answer === undefined || !/^y(es)?$/i.test(answer.trim())) return { code: 1, output: "not added" };
      const r = await conn.request<{ applied?: boolean }>("device.addBack", { id: named[0]!.id });
      return { code: 0, output: r?.applied === false ? `adding ${plain(name)} back waits for your OK on its card, in the app` : `added ${plain(name)} back` };
    }
    if (sub === "main") return await main(rest, conn, io);
    if (sub === "folders") {
      // Lane PW: the folders here another computer's command left unchecked (a Windows holder's list), and clearing one.
      if (rest.length === 0) {
        const r = await conn.request<{ unchecked: { path: string; why: string; at: number }[]; readable: boolean }>("computer.peerFolders", {});
        if (!r.readable) return { code: 1, output: "MOSS can't read its list of these folders: no command from another environment gets any folder here until it can" };
        if (r.unchecked.length === 0) return { code: 0, output: "no folder here is waiting for you to look at it" };
        return { code: 0, output: r.unchecked.map((u) => `${plain(u.path, 300)}\n  ${plain(u.why, 300)}`).join("\n") };
      }
      if (rest[0] !== "clear" || rest.length !== 2) return { code: 2, output: DEVICE_USAGE };
      const folder = rest[1]!;
      const answer = io.ask === undefined ? undefined : await io.ask(`Have you looked at ${plain(folder, 300)}? Commands from your other environments may write it again. [y/N] `);
      if (answer === undefined || !/^y(es)?$/i.test(answer.trim())) return { code: 1, output: "not cleared" };
      const r = await conn.request<{ cleared: boolean }>("computer.peerFolders.clear", { path: folder });
      return r.cleared ? { code: 0, output: `${plain(folder, 300)} is cleared: commands from your other environments may write it again` } : { code: 1, output: `${plain(folder, 300)} isn't on the list (see \`moss device folders\`)` };
    }
    if (sub === "pair") return await pair(rest, conn, io);
    if (sub === "key") {
      // `moss device key reset <program>` (lane XC, xc-6b): a program here whose answer key was lost (reinstalled, its
      // data cleared) may register a new one. Only the person's own terminal is taken (the CLI caller check).
      const [verb, program] = rest;
      const name = program === "moss" ? "MOSS" : program === "code" ? "MOSS Code" : program === "host" ? "MOSS's background helper" : undefined;
      if (verb !== "reset" || name === undefined || rest.length !== 2) return { code: 2, output: DEVICE_USAGE };
      const r = await conn.request<{ opened?: true; accepted?: true; card?: string; none?: true }>("device.programKey.reset", { program });
      if (r.none === true) return { code: 0, output: `${name} holds no key on this environment yet: open ${name} and it registers one` };
      if (r.accepted === true) return { code: 0, output: `${name}'s new key is accepted on this environment` };
      if (r.opened === true) return { code: 0, output: `${name} can register a new key in the next 10 minutes: open ${name} now` };
      return { code: 0, output: `${name}'s new key waits for your OK on its card: answer it in ${name}, or on another of your devices` };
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
      return d === undefined ? "an environment this environment doesn't know" : `${plain(d.name)}${d.isThis === true ? " (this environment)" : ""}`;
    };
    // No one chosen and no one holding: a single computer, or none picked yet.
    if (holder === null && chosen === null) return { code: 0, output: "no environment is the main one now: choose one with `moss device main set <name>`" };
    // A main is chosen but no one holds the lease now (an outage): name it, and say it can't be confirmed.
    if (holder === null && chosen !== null) {
      const here = devices.find((x) => x.id === chosen)?.isThis === true;
      return { code: 0, output: `${nameOf(chosen)} is the main environment, but it can't be ${here ? "confirmed" : "reached"} right now` };
    }
    if (holder !== null && chosen !== null && holder !== chosen) return { code: 0, output: `${nameOf(chosen)} is the main environment; ${nameOf(holder)} runs your bots for now` };
    const d = devices.find((x) => x.id === holder);
    return { code: 0, output: d === undefined ? "the main environment is one this environment doesn't know" : `${nameOf(holder!)} is the main environment` };
  }
  if (rest[0] !== "set" || rest.length !== 2) return { code: 2, output: DEVICE_USAGE };
  const name = rest[1]!;
  const named = devices.filter((x) => x.name === name);
  if (named.length === 0) return { code: 1, output: `no paired device is named ${plain(name)}` };
  if (named.length > 1) return { code: 1, output: `${named.length} devices are named ${plain(name)}: rename one first` };
  const d = named[0]!;
  if (d.runsCore !== true) return { code: 1, output: `${plain(d.name)} can't run bots, so it can't be the main environment` };
  const answer = io.ask === undefined ? undefined : await io.ask(`Make ${plain(d.name)} the main environment? Your bots run there from now on. [y/N] `);
  if (answer === undefined || !/^y(es)?$/i.test(answer.trim())) return { code: 1, output: "not changed" };
  const r = await conn.request<{ applied?: boolean; card?: unknown }>("main.set", { device: d.id });
  if (r?.applied === false) return { code: 0, output: `making ${plain(d.name)} the main environment waits for your OK on its card (on ${plain(d.name)}, or a device paired with it)` };
  return { code: 0, output: `${plain(d.name)} is the main environment now` };
}

async function pair(rest: readonly string[], conn: DeviceConn, io: DeviceIo): Promise<CliRun> {
  if (rest.length > 1 || (rest.length === 1 && rest[0] !== "--join")) return { code: 2, output: DEVICE_USAGE };
  const joins = rest[0] === "--join";
  // The words (or the code) are typed or there is no pairing: with no terminal, nothing is begun.
  if (io.ask === undefined) return { code: 1, output: joins ? "joining needs you to paste the pairing code: run it in a terminal" : "pairing needs you to type the four words: run it in a terminal" };
  let code: string | undefined;
  if (joins) {
    const pasted = (await io.ask("Paste the other environment's pairing code or line: "))?.trim();
    if (pasted === undefined || pasted === "") return { code: 1, output: "no code given: nothing joined" };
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
      if (left <= 0) throw new Error("the other device didn't answer in time");
      await new Promise<void>((r) => { wake = r; setTimeout(r, Math.min(left, 1_000)); });
    }
  };
  const ended = (ev: PairingEvent): string => ev.step === "expired" ? "the pairing expired" : `the pairing ended: ${plain(ev.reason ?? "no reason given", 200)}`;
  if (code !== undefined) return await join(code);
  const view = await conn.request<PairingView>("device.pair.begin", {});
  if (view.code !== undefined) io.print(`Pairing code: ${view.code}`);
  if (view.qr !== undefined) io.print(`On the other environment run: moss device pair --join, then paste this:\n${view.qr}\n(or scan the QR in the app)`);
  io.print("Waiting for the other device…");
  const id = view.pairingId;
  const cancel = async () => { await conn.request("device.pair.cancel", { pairingId: id }).catch(() => undefined); };
  let words = view.words;
  if (words === undefined) {
    const ev = await next(id, ["words", "failed", "expired"]);
    if (ev.step !== "words" || ev.words === undefined) return { code: 1, output: ev.step === "expired" ? "the pairing code expired" : `the pairing ended: ${plain(ev.reason ?? "no reason given", 200)}` };
    words = ev.words;
    if (ev.peerName !== undefined) io.print(`The other device calls itself: ${plain(ev.peerName)}`);
  }
  io.print(`Check that the other device shows these four words: ${words.join(" ")}`);
  const typed = await io.ask("Type the four words to confirm: ");
  if (typed === undefined || typedWords(typed).join(" ") !== words.map((w) => w.toLowerCase()).join(" ")) {
    await cancel();
    return { code: 1, output: "the words didn't match: the pairing is cancelled" };
  }
  await conn.request("device.pair.confirm", { pairingId: id, words: typedWords(typed) });
  const end = await next(id, ["done", "failed", "expired"]);
  return end.step === "done" ? { code: 0, output: "paired" } : { code: 1, output: ended(end) };

  /** The side that joins: nothing is asked here. The person compares the words and confirms on the environment that shows the code. */
  async function join(theirs: string): Promise<CliRun> {
    // Heard from before the dialling on: an interrupted command never leaves the engine joining by itself.
    let stop = () => {};
    const stopped = new Promise<"stopped">((r) => { stop = () => r("stopped"); });
    const off = io.onStop?.(stop);
    let joined: PairingView | undefined;
    const cancelIt = async () => { if (joined !== undefined) await conn.request("device.pair.cancel", { pairingId: joined.pairingId }).catch(() => undefined); };
    try {
      joined = await conn.request<PairingView>("device.pair.join", { code: theirs });
      const { pairingId, words, peerName } = joined;
      const name = plain(peerName ?? "the other environment");
      io.print(`Joining ${name}.`);
      if (words !== undefined) io.print(`The four words: ${words.join(" ")}`);
      io.print(`Compare them on ${name} and confirm there. Waiting for it… (Ctrl+C cancels)`);
      const over = next(pairingId, ["done", "failed", "expired"]);
      over.catch(() => undefined);
      const first = await Promise.race([stopped, over]);
      if (first !== "stopped") return first.step === "done" ? { code: 0, output: "paired" } : { code: 1, output: ended(first) };
      await cancelIt();
      // Confirmed there in the same moment: then it is paired on both, and said so.
      if (events.some((e) => e.pairingId === pairingId && e.step === "done")) return { code: 0, output: "paired: it was confirmed before you cancelled" };
      return { code: 1, output: "cancelled: nothing was paired" };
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
