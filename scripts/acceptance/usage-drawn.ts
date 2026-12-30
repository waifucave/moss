// Row 4.19's drawing: the usage plugin's Settings section, read as drawn on the real app (offscreen), and a card in the window under a
// resting pointer. What a turn counted shows as "N in · M out" with a MOSS row; an empty section says "No usage yet".
import type { Cdp } from "./cdp";
import { scaled } from "./time-scale";

/** What is wrong with the drawn Usage section's text (a period, a total "N in · M out", a table by source), or undefined when it shows MOSS's counted tokens. */
export function settingsDrawnProblem(text: string): string | undefined {
  const flat = JSON.stringify(text.replace(/\s+/g, " ").slice(0, 200));
  if (/No usage yet/.test(text)) return `it says it has no usage: ${flat}`;
  if (!/MOSS/.test(text)) return `it has no MOSS row: ${flat}`;
  if (!/\d[\d.,]*[kKmM]? in · \d[\d.,]*[kKmM]? out/.test(text)) return `it shows no "N in · M out" total: ${flat}`;
  return undefined;
}

const treeDocs = async (cdp: Cdp) => (await cdp.documents()).filter((d) => d.url.startsWith("moss-plugin://moss/") || d.url.startsWith("moss-plugin://alpha"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(what: string, ms: number, probe: () => Promise<T | undefined>, hint?: () => Promise<string>): Promise<T> {
  const long = scaled(ms);
  const end = Date.now() + long;
  for (;;) {
    const v = await probe().catch(() => undefined);
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`${what} didn't show within ${long} ms${hint === undefined ? "" : `: ${await hint().catch(() => "")}`}`);
    await sleep(300);
  }
}

async function clickIn(cdp: Cdp, what: string, selector: string, text: string | undefined, ms = 20_000): Promise<void> {
  const at = await until(what, ms, async () => {
    for (const d of await treeDocs(cdp)) {
      const c = await cdp.centerOf(d.session, selector, text).catch(() => undefined);
      if (c !== undefined) return { session: d.session, c };
    }
    return undefined;
  });
  await cdp.click(at.session, at.c.x, at.c.y);
}

/** The Settings window's Usage section, opened the user's way (the sidebar's gear, then the section), and its drawn text. */
export async function settingsUsageText(cdp: Cdp): Promise<string> {
  await clickIn(cdp, "the Settings button", "button[aria-label=Settings]", undefined);
  await clickIn(cdp, "the Settings window's Usage section", "button.cl-settings__section", "Usage");
  const text = await until("the Usage section's drawn text", 20_000, async () => {
    for (const d of await treeDocs(cdp)) {
      const v = await cdp.evaluate(d.session, `(() => { const t = document.body ? document.body.innerText : ''; return /Plans/.test(t) && /\\d[\\d.,]*[kKmM]? in · \\d[\\d.,]*[kKmM]? out|No usage yet/.test(t) && !/Reading usage/.test(t) ? t : null; })()`).catch(() => null);
      if (typeof v === "string" && v !== "") return v;
    }
    return undefined;
  }, async () => {
    const seen: string[] = [];
    for (const d of await treeDocs(cdp)) seen.push(`${d.url.slice(0, 50)}: ${String(await cdp.evaluate(d.session, "document.body ? document.body.innerText.replace(/\\s+/g, ' ').slice(0, 90) : ''").catch(() => "")).slice(0, 90)}`);
    const dialogs: string[] = [];
    for (const d of await treeDocs(cdp)) {
      const v = await cdp.evaluate(d.session, "(() => { const s = document.querySelector('[class*=cl-settings]'); return s ? s.innerText.replace(/\\s+/g, ' ').slice(0, 500) : null; })()").catch(() => null);
      if (typeof v === "string") dialogs.push(v);
    }
    const errors = cdp.console.filter((c) => /error|warn/i.test(c.level)).slice(-8).map((c) => `${c.level}: ${c.text.replace(/\s+/g, " ").slice(0, 200)}`);
    return `settings text: ${dialogs.join(" || ") || "no settings element"}; console: ${errors.join(" | ") || "none"}; documents: ${seen.join(" | ")}`;
  });
  // Closed again the user's way, so no later step meets the dialog.
  for (const type of ["keyDown", "keyUp"]) for (const d of await treeDocs(cdp)) await cdp.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, d.session).catch(() => undefined);
  return text;
}

/** A pending card in the window, with the pointer put on it and watched for `holdMs`: the card's own height, sampled every 100 ms, each
 *  distinct state kept once with its time. A hover must not change it: a card that grew or folded under the pointer would put its
 *  buttons somewhere else than the person aims. */
export async function cardHolds(cdp: Cdp, id: string, holdMs = 5_000, beforeHover?: () => void): Promise<{ at: number; sig: string }[]> {
  const card = `[data-moss-card="${id}"]`;
  const doc = await until("the card in the window", 30_000, async () => {
    for (const d of await cdp.documents()) if ((await cdp.evaluate(d.session, `document.querySelector(${JSON.stringify(card)}) !== null`).catch(() => false)) === true) return d;
    return undefined;
  });
  // The card is born and rests before the pointer comes.
  await sleep(2_000);
  const c = await cdp.centerOf(doc.session, card, undefined);
  if (c === undefined) throw new Error("the card has no place to put the pointer on");
  beforeHover?.();
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: c.x, y: c.y }, doc.session);
  const probe = `(() => { const e = document.querySelector(${JSON.stringify(card)}); return e ? 'card=' + e.offsetWidth + 'x' + e.offsetHeight : 'no card'; })()`;
  const states: { at: number; sig: string }[] = [];
  const t0 = Date.now();
  while (Date.now() - t0 < holdMs) {
    const sig = String(await cdp.evaluate(doc.session, probe).catch(() => ""));
    if (sig !== "" && states.at(-1)?.sig !== sig) states.push({ at: Date.now() - t0, sig });
    await sleep(100);
  }
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 }, doc.session).catch(() => undefined);
  return states;
}
