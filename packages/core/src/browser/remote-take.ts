// Another device of the person takes a computer's browser tab over (the owner's ruling of 2026-12-10, "take over the browser
// the agent is controlling", for the phone and the person's other computers; spec §12.1). The phone watches a tab
// (`browser.stream`), says `browser.take { tab, stream }`, and then sends the person's input as JSON lines on a link stream
// labelled `browser.input`; `browser.giveBack` (or the end of its watch) lets the tab go. The call and the stream are the
// protocol's (`BROWSER_METHODS.browserTake`); this file is the engine's half:
//
// * WHO: only the person's own call (the handlers in `methods.ts` check it: `noSessions`'s rule), and only on a stream THIS
//   device is watching, of THIS tab (`BrowserService.streamViewer`, which reads the device from the authenticated link).
// * WHAT A TAKE IS: the tab held as the person (`BrowserService.hold`), so the agents' commands on it are refused and the
//   session that owns it is told in its own conversation (`handback.ts` hears the held flag change). A tab someone else holds
//   (the person at this computer, or another device) is not taken from them.
// * THE INPUT: lines of `TabInputEvent`, at most `BROWSER_INPUT_LINE_MAX` bytes each, from the one device that holds the tab
//   through the stream the stream's meta names; a line from a device that no longer holds it is dropped, a stream that was
//   never bound to a take is aborted. Events go to the program that runs the page (`host.tab.input`) where there is one, else
//   as DevTools input (`input-cdp.ts`), the way the headless shell takes them; in order, one batch after another.
// * THE END: the hold ends on the device's `browser.giveBack`, when its watch stream ends (stopped, its tab closed, the
//   link dropped, the device revoked), when the tab closes, and when something else lets the tab go (the view hiding it).
import { BROWSER_INPUT_LINE_MAX, BrowserInputMeta, TabInputEvent } from "@waifucave/moss-protocol";
import type { LinkStream, LinkTransport } from "../contracts/link-transport";
import { touchCdp } from "./device-view";
import { tabInputsToCdp } from "./input-cdp";
import { BrowserError } from "./policy";
import type { BrowserEvent, BrowserService } from "./service";

/** How many lines may wait to be forwarded before the oldest are dropped (a viewer sending faster than the page takes them). */
export const INPUT_QUEUE_MAX = 512;
/** At most this many events go in one batch to the pages' owner (its door takes 256). */
const BATCH_MAX = 256;

export interface RemoteTakeOptions {
  service: Pick<BrowserService, "hold" | "streamViewer" | "stream" | "onStreamEnded" | "onEvent" | "tabs" | "cdp">;
  /** Takes the streams a viewer opens under a label (`LinkTransport.onStream`). */
  transport: Pick<LinkTransport, "onStream" | "watch">;
  /** The events to the program that runs the pages (`host.tab.input` through the host door): true when it took them, false
   *  when no such program runs here (the events then go as DevTools input). */
  hostInput?(tab: string, events: TabInputEvent[]): Promise<boolean>;
  /** Whether the tab is shown as a phone's or a tablet's page (`device-view.ts`): the person's finger is a touch there. */
  asDevice?(tab: string): boolean;
  log?(line: string): void;
}

interface Holder { device: string; stream: string }

export class RemoteTake {
  private readonly holders = new Map<string, Holder>();
  private readonly offs: (() => void)[] = [];
  private readonly log: (line: string) => void;

  constructor(private readonly o: RemoteTakeOptions) {
    this.log = o.log ?? (() => {});
    this.offs.push(o.transport.onStream("browser.input", (stream, meta, from) => this.input(stream, meta, from)));
    this.offs.push(o.service.onStreamEnded((info) => { if (this.holders.get(info.tab)?.stream === info.stream) this.release(info.tab, `its watch stream ended (${info.reason})`); }));
    this.offs.push(o.transport.watch((view) => { if (!view.up) this.releaseDevice(view.peer, "its link went down"); }));
    this.offs.push(o.service.onEvent((e) => this.event(e)));
  }

  /** The device holding `tab` through a take, if any. */
  holder(tab: string): string | undefined {
    return this.holders.get(tab)?.device;
  }

  /** `browser.take`: `device` (from its authenticated link) takes `tab` through its own watch `stream`. */
  take(device: string, tab: string, stream: string): void {
    const viewer = this.o.service.streamViewer(stream);
    if (viewer === undefined || viewer.device !== device || viewer.tab !== tab) {
      throw new BrowserError("not_yours", "a tab is taken through the stream this device is watching it on");
    }
    const held = this.o.service.tabs({ kind: "user" }).find((t) => t.id === tab);
    if (held === undefined) throw new BrowserError("no_tab", `there's no tab ${tab}`);
    const current = this.holders.get(tab);
    if (current !== undefined && current.device !== device) throw new BrowserError("held", "another of the person's devices has this tab");
    if (current === undefined && held.heldByUser) throw new BrowserError("held", "the person is using this tab at the environment it is on");
    this.holders.set(tab, { device, stream });
    if (!held.heldByUser) this.o.service.hold(tab, true);
  }

  /** `browser.giveBack` from a device: it lets go of a tab it took. A tab nobody holds is already given back; one another
   *  device took is not this device's to give back. */
  giveBack(device: string, tab: string): void {
    const h = this.holders.get(tab);
    if (h === undefined) return;
    if (h.device !== device) throw new BrowserError("not_yours", "this tab was taken by another device");
    this.release(tab, "it was given back");
  }

  /** Stops hearing events and streams. */
  dispose(): void {
    for (const off of this.offs.splice(0)) off();
    this.holders.clear();
  }

  private release(tab: string, why: string): void {
    if (this.holders.delete(tab)) {
      try { this.o.service.hold(tab, false); } catch { /* the tab is gone */ }
      this.log(`browser: a device gave tab ${tab} back (${why})`);
    }
  }

  private releaseDevice(device: string, why: string): void {
    for (const [tab, h] of [...this.holders]) if (h.device === device) this.release(tab, why);
  }

  private event(e: BrowserEvent): void {
    if (e.type === "tab_closed") {
      this.holders.delete(e.id);
      return;
    }
    // The host gave the tab back or hid it. End just the holder's stream so its viewer also returns to pictures.
    // A viewer's own giveBack already removed the holder before changing the tab.
    if (e.tab.heldByUser) return;
    const h = this.holders.get(e.tab.id);
    if (!h) return;
    this.holders.delete(e.tab.id);
    if (this.o.service.streamViewer(h.stream) !== undefined) {
      void this.o.service.stream({ kind: "user" }, e.tab.id, { on: false }, h.device).catch(() => this.log("browser: the tab stream couldn't be stopped"));
    }
  }

  /** A viewer's `browser.input` stream. */
  private input(stream: LinkStream, rawMeta: unknown, from: string): void {
    const meta = BrowserInputMeta.safeParse(rawMeta);
    const viewer = meta.success ? this.o.service.streamViewer(meta.data.stream) : undefined;
    const holder = viewer === undefined ? undefined : this.holders.get(viewer.tab);
    if (!meta.success || viewer === undefined || viewer.device !== from || holder === undefined || holder.device !== from || holder.stream !== meta.data.stream) {
      stream.abort("input is sent by the device that took the tab, on the stream it took it with");
      return;
    }
    const tab = viewer.tab;
    const taken = meta.data.stream;
    const queue: TabInputEvent[][] = [];
    let running = false;
    let failing = false;
    let pending = new Uint8Array(0);
    const pump = async (): Promise<void> => {
      if (running) return;
      running = true;
      try {
        for (let batch = queue.shift(); batch !== undefined; batch = queue.shift()) {
          // A device that no longer holds the tab has its input dropped, line by line as it comes to be forwarded.
          const h = this.holders.get(tab);
          if (h === undefined || h.device !== from || h.stream !== taken) { queue.length = 0; break; }
          try {
            await this.forward(tab, batch);
            failing = false;
          } catch (err) {
            this.log(`browser: input to tab ${tab} wasn't taken: ${err instanceof Error ? err.message : String(err)}`);
            // The device is told, once for a run of failures (not once per batch): its taps do nothing, and it should say so.
            if (!failing) {
              failing = true;
              void stream.write(inputFailedLine()).catch(() => undefined);
            }
          }
        }
      } finally {
        running = false;
      }
    };
    const offData = stream.onData((chunk) => {
      const joined = new Uint8Array(pending.byteLength + chunk.byteLength);
      joined.set(pending, 0);
      joined.set(chunk, pending.byteLength);
      let start = 0;
      const events: TabInputEvent[] = [];
      for (let i = joined.indexOf(10, start); i >= 0; i = joined.indexOf(10, start)) {
        const line = joined.subarray(start, i);
        start = i + 1;
        const ev = parseLine(line);
        if (ev !== undefined) events.push(ev);
      }
      pending = joined.slice(start);
      if (pending.byteLength + 1 > BROWSER_INPUT_LINE_MAX) {
        // A line with no end within the limit: this sender isn't speaking the format.
        stream.abort("an input line is at most 4 KiB");
        offData();
        return;
      }
      for (let i = 0; i < events.length; i += BATCH_MAX) queue.push(events.slice(i, i + BATCH_MAX));
      while (queue.length > INPUT_QUEUE_MAX) queue.shift();
      void pump();
    });
    stream.onEnd(() => { offData(); queue.length = 0; });
  }

  /** The tabs shown as a device where a finger is down now. */
  readonly #touching = new Set<string>();

  private async forward(tab: string, events: TabInputEvent[]): Promise<void> {
    if (this.o.asDevice?.(tab) === true) {
      // In order, each kind of event by its own way: a touch through DevTools, the rest as on any page.
      for (const ev of events) {
        if (ev.kind !== "mouse") { await this.#asOnAnyPage(tab, [ev]); continue; }
        const { commands, touching } = touchCdp(ev, this.#touching.has(tab));
        if (touching) this.#touching.add(tab); else this.#touching.delete(tab);
        for (const c of commands) await this.o.service.cdp({ kind: "user" }, tab, c.method, c.params);
      }
      return;
    }
    this.#touching.delete(tab);
    await this.#asOnAnyPage(tab, events);
  }

  async #asOnAnyPage(tab: string, events: TabInputEvent[]): Promise<void> {
    if (await this.o.hostInput?.(tab, events) === true) return;
    for (const c of tabInputsToCdp(events)) await this.o.service.cdp({ kind: "user" }, tab, c.method, c.params);
  }
}

const fromUtf8 = new TextDecoder("utf-8", { fatal: false });

/** The one line the engine writes back on a device's `browser.input` stream when the page isn't taking its input: `BrowserInputReply`
 *  (protocol browser.ts) as a JSON line. Fixed words, never the failure's own message (it can name the host's paths). */
export function inputFailedLine(): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify({ error: "The page isn't taking your input right now.", code: "input_failed" })}\n`);
}

/** One line of input as an event, or undefined for a line that is not one (dropped). */
export function parseLine(line: Uint8Array): TabInputEvent | undefined {
  // The limit counts the newline the sender ended the line with.
  if (line.byteLength === 0 || line.byteLength + 1 > BROWSER_INPUT_LINE_MAX) return undefined;
  try {
    const parsed = TabInputEvent.safeParse(JSON.parse(fromUtf8.decode(line)));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
