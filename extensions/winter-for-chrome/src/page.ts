// OpenSky for Chrome — the page that opens once: right after adding the extension it says "Connected", or what is still missing, and
// follows it; to someone who had the extension before it asks whether agents in MOSS may work in this browser (consent.ts). Nothing
// connects before that yes.
declare const chrome: any;

interface Status { state: string; title: string; line: string }

const LOOK_MS = 1000;
const el = (id: string): HTMLElement => document.getElementById(id)!;
let notNow = false;

function show(s: Status): void {
  document.body.dataset.state = s.state;
  const off = s.state === "off";
  el("title").textContent = off && notNow ? "Nothing is connected" : s.title;
  el("line").textContent = off && notNow ? "You can allow it later from the extension's button in the toolbar." : s.state === "connected" ? `${s.line} You can close this page.` : s.line;
  el("ask").hidden = !off || notNow;
}

async function look(): Promise<void> {
  try { show(await chrome.runtime.sendMessage({ type: "status" }) as Status); } catch { /* the worker is starting: the next look has it */ }
}

el("allow").addEventListener("click", () => { void chrome.runtime.sendMessage({ type: "allow", allowed: true }).finally(look); });
el("no").addEventListener("click", () => { notNow = true; void look(); });
void look();
setInterval(() => { if (!document.hidden) void look(); }, LOOK_MS);
