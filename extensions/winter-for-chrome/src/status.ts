// OpenSky for Chrome — what the toolbar button says and does. Idle: how the connection to MOSS stands (the menu and the tooltip say
// it; a "!" only where the person alone can put it right). While an agent is driving any tab: the button IS Stop — a red "STOP" badge,
// no menu, and a click stops every agent in every driven tab (the controllers' `stopDriven`). Stop lives here, in the browser's own
// toolbar, because nothing a page shows can be trusted to be the extension's. While an agent WAITS on a tab it handed to the user (a
// sign-in; the other app's alone), the button stays the menu — its Done for that tab first, and Stop as a button there when other tabs
// are driven — so the user's click never stops another task instead of answering.
import type { ChromeApi } from "./chrome-api";
import { PRODUCT_NAME } from "./product";
import { needsPerson, wordsOf } from "./words";

export type ExtensionStatus =
  | { state: "connecting" }
  | { state: "connected"; backend: { id: string; name: string } }
  | { state: "host-missing"; detail?: string }
  | { state: "no-daemon" }
  | { state: "unverified" }
  | { state: "refused"; message: string }
  | { state: "mismatch"; message: string }
  | { state: "unavailable"; message: string };

export const STOP_BADGE = "STOP";

/** One app's link: how it stands, or undefined while it is not allowed (its port is never opened). */
export class ClientLink {
  private current: ExtensionStatus | undefined;

  constructor(private readonly changed: () => void = () => undefined) {}

  get(): ExtensionStatus | undefined {
    return this.current;
  }

  set(next: ExtensionStatus): void {
    this.current = next;
    this.changed();
  }

  clear(): void {
    this.current = undefined;
    this.changed();
  }
}

export const tabsWords = (n: number): string => (n === 1 ? "a tab" : `${n} tabs`);

export class StatusBoard {
  /** MOSS, through OpenSky: what the button, the menu and the page speak of. */
  readonly moss = new ClientLink(() => this.render());
  /** The other app this extension still serves. While it isn't there, nothing says so. */
  readonly other = new ClientLink(() => this.render());
  private driven = 0;
  private readonly drivenBy = new Map<string, number>();
  private waiting = 0;
  private needs = 0;

  constructor(private readonly chrome: ChromeApi, private readonly browser: string = "browser") {}

  drivenTabs(): number {
    return this.driven;
  }

  /** How many tabs a client is driving now. More than none, from any client, turns the toolbar button into Stop — and its click stops
   *  every client's driven tabs. */
  setDriven(count: number, client: string): void {
    if ((this.drivenBy.get(client) ?? 0) === count) return;
    if (count === 0) this.drivenBy.delete(client);
    else this.drivenBy.set(client, count);
    this.driven = [...this.drivenBy.values()].reduce((a, b) => a + b, 0);
    this.render();
  }

  /** How many tabs an agent handed to the user and waits on (a blue "!" badge; the menu offers Done). */
  setWaiting(count: number): void {
    if (count === this.waiting) return;
    this.waiting = count;
    this.render();
  }

  /** How many optional permissions the other app asked for and lacks (a "!" until the user decides in the menu). */
  setNeeds(count: number): void {
    if (count === this.needs) return;
    this.needs = count;
    this.render();
  }

  private render(): void {
    // Best effort throughout: the action may not be ready while the worker starts.
    const show = (popup: string, badge: string, color: string, title: string): void => {
      void this.chrome.action.setPopup({ popup }).catch(() => undefined);
      void this.chrome.action.setBadgeText({ text: badge }).catch(() => undefined);
      void this.chrome.action.setBadgeBackgroundColor({ color }).catch(() => undefined);
      void this.chrome.action.setTitle({ title }).catch(() => undefined);
    };
    if (this.driven > 0 && this.waiting === 0) return show("", STOP_BADGE, "#c62828", `Stop: an agent is working in ${tabsWords(this.driven)} of this browser`);
    if (this.waiting > 0) return show("popup.html", "!", "#3b6fd8", `An agent is waiting for you: open this menu when you're done${this.driven > 0 ? " (Stop is there too)" : ""}`);
    const s = this.moss.get();
    if (this.needs > 0 && this.other.get()?.state === "connected") return show("popup.html", "!", "#d9822b", `${PRODUCT_NAME}: an agent asked for something this browser hasn't allowed yet. Open this menu`);
    const w = wordsOf(s, this.browser);
    show("popup.html", needsPerson(s) ? "!" : "", "#d9822b", s === undefined ? PRODUCT_NAME : `${PRODUCT_NAME}: ${s.state === "connected" ? w.title.toLowerCase() : w.line}`);
  }
}
