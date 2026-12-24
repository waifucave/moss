// What a person sees of MOSS Code's window while its document loads again (a plugin put in, switched on or off): looked at over and over, only the document
// that stands on the screen, and only what must not change under them: the sidebar with its sessions and the name at its foot, the bar's buttons, the
// session's tab with its conversation, and the message box with what they were typing (but for what a row types on with meanwhile: `TYPED_ON`).
import type { Cdp } from "./cdp";

/** Digits, a face, and an é with the accent it is put together from: what a row types while the window loads. The rest of the box must stay as it was. */
export const TYPED_ON = /[0-9🙂é´]+/gu;
/** What stands on the screen now, in the words and counts a person would miss. */
const SEEN = `JSON.stringify({
  sidebar: (document.querySelector(".cl-sidebar")?.innerText ?? "nothing").replace(/\\s+/g, " ").trim(),
  sessions: document.querySelectorAll(".cl-sidebar .cl-sidebar__agent .cl-sidebar__row").length,
  bar: document.querySelectorAll(".cl-window__bar button").length,
  tab: document.querySelectorAll(".cl-window__content .cl-agent-tab[data-place=main]").length,
  conversation: document.querySelectorAll(".cl-agent-tab .cl-conv, .cl-agent-tab iframe[data-moss-drawn]").length > 0 ? "drawn" : "nothing",
  box: document.querySelector(".cl-composer textarea")?.value.replace(/${TYPED_ON.source}/gu, "") ?? "nothing",
  foot: (document.querySelector(".cl-composer")?.innerText ?? "nothing").replace(/\\s+/g, " ").trim(),
  loading: /Loading…/.test(document.querySelector(".cl-window")?.innerText ?? "Loading…"),
})`;

export interface Watched { /** How many looks found a document on the screen, and how many documents stood there one after the other. */ looks: number; documents: number; /** Each other thing seen than at first, with when. */ changes: string[] }

/** Looks until `stop`. The first look is what the rest must be. */
export async function watchWindow(cdp: Cdp): Promise<{ first: Record<string, unknown>; stop: () => Promise<Watched> }> {
  const root = cdp.mainPage();
  if (root === undefined) throw new Error("no main window to watch");
  const showing = async (): Promise<string | undefined> => (await cdp.evaluate(root, "[...document.querySelectorAll('#moss-stage iframe')].filter((f) => f.dataset.mossPending === undefined).map((f) => f.src).join(' ')").catch(() => undefined)) as string | undefined;
  const look = async (): Promise<{ at: string; seen: Record<string, unknown> } | undefined> => {
    const at = await showing();
    if (at === undefined || at === "") return undefined;
    const all = await Promise.all(cdp.frameSessions().map((s) => cdp.evaluate(s, `location.href === ${JSON.stringify(at)} ? ${SEEN} : null`).catch(() => null)));
    const seen = all.find((v): v is string => typeof v === "string");
    // Changed over between the two: this look says nothing.
    return seen === undefined || (await showing()) !== at ? undefined : { at, seen: JSON.parse(seen) as Record<string, unknown> };
  };
  let first = await look();
  for (const end = Date.now() + 5_000; first === undefined && Date.now() < end; ) first = await look();
  if (first === undefined) throw new Error("the window shows no document");
  const t0 = Date.now(), changes: string[] = [], documents = new Set([first.at]);
  let looks = 1, over = false, last = JSON.stringify(first.seen);
  const going = (async () => {
    while (!over) {
      const l = await look();
      if (l !== undefined) {
        looks++;
        documents.add(l.at);
        const now = JSON.stringify(l.seen);
        if (now !== last) {
          last = now;
          const other = Object.entries(l.seen).filter(([k, v]) => v !== first!.seen[k]).map(([k, v]) => `${k}: ${JSON.stringify(v).slice(0, 160)}`);
          changes.push(`+${Date.now() - t0} ms, document ${[...documents].indexOf(l.at) + 1}: ${other.join(", ") || "as at first again"}`);
        }
      }
      await new Promise((r) => setTimeout(r, 8));
    }
  })();
  return { first: first.seen, stop: async () => { over = true; await going; return { looks, documents: documents.size, changes }; } };
}
