// OpenSky for Chrome — the toolbar menu: how the connection to MOSS stands, the person's yes where it is still missing, and the way to
// take it back. For the other app the extension still serves, while that one is connected: the switches of the optional permissions
// (history, bookmarks, a file a page makes) and — while it has handed the tab in front to the user (a sign-in) — Done / Stop waiting,
// with Stop for the tabs still driven (the button is the menu then, not Stop).
import { tabsWords } from "./status";

declare const chrome: any;

interface Status { state: string; title: string; line: string; waiting: number[]; driven: number; needs: string[]; other: boolean }

const el = (id: string): HTMLElement => document.getElementById(id)!;
const allowed = el("allowed") as HTMLInputElement;

async function frontTabId(): Promise<number | undefined> {
  // This window's tabs, and the one in front (read only: nothing here moves anything).
  const tabs = (await chrome.tabs.query({ currentWindow: true })) as Array<{ id?: number; active?: boolean }>;
  return tabs.find((t) => t.active === true)?.id;
}

function answer(tabId: number, isDone: boolean): void {
  void chrome.runtime.sendMessage({ type: "userDone", tabId, done: isDone }).finally(() => window.close());
}

/** The optional permissions' switches: each asks the browser on the user's own click (a request needs it), or gives
 *  the permission back. One that was asked for and is missing is highlighted. */
async function permissionSwitches(needed: string[]): Promise<void> {
  for (const box of Array.from(document.querySelectorAll<HTMLInputElement>("input[data-permission]"))) {
    const name = box.dataset.permission ?? "";
    box.checked = (await chrome.permissions.contains({ permissions: [name] })) === true;
    if (needed.includes(name) && !box.checked) box.parentElement?.classList.add("needed");
    // A permission given before stays where it can be taken back, with or without the app it was given for.
    if (box.checked) el("permissions").hidden = false;
    box.addEventListener("change", () => {
      const ask = box.checked ? chrome.permissions.request({ permissions: [name] }) : chrome.permissions.remove({ permissions: [name] });
      void ask.then((ok: boolean) => {
        if (!ok) box.checked = !box.checked;
        if (box.checked) box.parentElement?.classList.remove("needed");
      }, () => { box.checked = !box.checked; });
    });
  }
}

const status = (): Promise<Status> => chrome.runtime.sendMessage({ type: "status" }) as Promise<Status>;

function link(s: Status): void {
  document.body.dataset.state = s.state;
  el("title").textContent = s.title;
  el("line").textContent = s.line;
  el("ask").hidden = s.state !== "off";
  el("on").hidden = s.state === "off";
  allowed.checked = s.state !== "off";
}

function allow(yes: boolean): void {
  allowed.disabled = true;
  void chrome.runtime.sendMessage({ type: "allow", allowed: yes }).then(status).then(link).finally(() => { allowed.disabled = false; });
}

el("allow").addEventListener("click", () => allow(true));
allowed.addEventListener("change", () => allow(allowed.checked));

void status().then(async (s) => {
  link(s);
  // It connects while the menu is open: the menu follows.
  setInterval(() => { if (!allowed.disabled) void status().then(link, () => undefined); }, 1000);
  el("permissions").hidden = !s.other;
  void permissionSwitches(s.needs);
  const front = s.waiting.length > 0 ? await frontTabId() : undefined;
  if (front !== undefined && s.waiting.includes(front)) {
    el("waiting").hidden = false;
    el("done").addEventListener("click", () => answer(front, true));
    el("stop").addEventListener("click", () => answer(front, false));
  }
  if (s.driven > 0) {
    el("driving").hidden = false;
    el("driving-line").textContent = `An agent is working in ${tabsWords(s.driven)} of this browser.`;
    el("stop-all").addEventListener("click", () => { void chrome.runtime.sendMessage({ type: "stopDriven" }).finally(() => window.close()); });
  }
}, () => undefined);
