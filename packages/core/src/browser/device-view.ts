// A tab shown as a phone's or a tablet's page for the person's phone (`browser.device`): the desktop panel's device preview
// (plugins/moss/plugins/browser-view/client/device.ts, presenting.ts) from another device. The tab lays out at the device's size, drawn for no
// window, with touch and a mobile user agent. The size is the phone's while it watches: a give-up of the watch, a window of this environment
// that shows the tab, or the phone's own word make it a desktop's page again.
import type { BrowserDevice, TabInputEvent } from "@waifucave/moss-protocol";
import { tabInputToCdp, type CdpCommand } from "./input-cdp";
import { BrowserError } from "./policy";
import type { BrowserEvent, BrowserService } from "./service";

/** The person's finger on a page shown as a device: the left button's press, moves and release are one touch, as in the desktop's preview. */
export function touchCdp(ev: TabInputEvent, touching: boolean): { commands: CdpCommand[]; touching: boolean } {
  if (ev.kind !== "mouse" || (ev.button ?? "left") !== "left") return { commands: tabInputToCdp(ev), touching };
  const at = [{ x: Math.max(0, ev.x), y: Math.max(0, ev.y) }];
  const touch = (type: string, touchPoints: { x: number; y: number }[]): CdpCommand => ({ method: "Input.dispatchTouchEvent", params: { type, touchPoints } });
  if (ev.type === "down") return { commands: [touch("touchStart", at)], touching: true };
  // (A move with no finger down is nothing on a phone.)
  if (!touching) return { commands: [], touching };
  if (ev.type === "move" || ev.type === "enter") return { commands: [touch("touchMove", at)], touching };
  return { commands: [touch(ev.type === "up" ? "touchEnd" : "touchCancel", [])], touching: false };
}

interface Shown { device: string; stream: string }

export class DeviceViews {
  readonly #shown = new Map<string, Shown>();
  readonly #offs: (() => void)[] = [];
  /** One change of a tab at a time: a size picked while the one before is still being put on waits for it. */
  readonly #chain = new Map<string, Promise<void>>();

  constructor(private readonly service: Pick<BrowserService, "streamViewer" | "onStreamEnded" | "onEvent" | "tabs" | "present">, private readonly holder: (tab: string) => string | undefined = () => undefined, private readonly log: (line: string) => void = () => {}) {
    this.#offs.push(service.onStreamEnded((info) => {
      if (this.#shown.get(info.tab)?.stream !== info.stream) return;
      this.#shown.delete(info.tab);
      if (info.reason !== "closed") void this.#next(info.tab, () => service.present(info.tab, undefined)).catch(() => this.log(`browser: tab ${info.tab} kept a phone's size after its watch ended`));
    }));
    this.#offs.push(service.onEvent((e) => this.#event(e)));
  }

  /** Whether the tab is shown as a device now. */
  shows(tab: string): boolean { return this.#shown.has(tab); }

  /** `browser.device`: `device` (from its authenticated link) shows the tab it watches as `as`, or as it was. */
  async show(device: string, tab: string, stream: string, as: BrowserDevice | undefined): Promise<void> {
    const viewer = this.service.streamViewer(stream);
    if (viewer === undefined || viewer.device !== device || viewer.tab !== tab) throw new BrowserError("not_yours", "a tab's size is chosen through the stream this device is watching it on");
    const now = this.#shown.get(tab);
    if (now !== undefined && now.device !== device) throw new BrowserError("held", "another of the person's devices has this tab");
    const held = this.service.tabs({ kind: "user" }).find((t) => t.id === tab)?.heldByUser === true, by = this.holder(tab);
    if (held && by !== device) throw new BrowserError("held", "the person is using this tab at the environment it is on");
    if (as === undefined && now === undefined) return;
    await this.#next(tab, async () => {
      if (as === undefined) { this.#shown.delete(tab); return this.service.present(tab, undefined); }
      try { await this.service.present(tab, as); } catch (e) {
        this.#shown.delete(tab);
        await this.service.present(tab, undefined).catch(() => undefined);
        throw e;
      }
      // The watch ended while the size was being put on: nobody looks at it so any more.
      if (this.service.streamViewer(stream) === undefined) return this.service.present(tab, undefined);
      this.#shown.set(tab, { device, stream });
    });
  }

  dispose(): void {
    for (const off of this.#offs.splice(0)) off();
    this.#shown.clear();
  }

  #next(tab: string, work: () => Promise<unknown>): Promise<void> {
    const run = (this.#chain.get(tab) ?? Promise.resolve()).catch(() => undefined).then(async () => { await work(); });
    this.#chain.set(tab, run);
    void run.catch(() => undefined).then(() => { if (this.#chain.get(tab) === run) this.#chain.delete(tab); });
    return run;
  }

  /** A window here shows the tab: it has its size from there, and the program that runs it undid the device. */
  #event(e: BrowserEvent): void {
    if (e.type === "tab_closed" || e.tab.place === "shown") this.#shown.delete(e.type === "tab_closed" ? e.id : e.tab.id);
  }
}
