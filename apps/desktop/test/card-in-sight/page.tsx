// Where a card that asks stands in both apps: their own card parts in their own layers, with their own stylesheets. `play` draws one case and says where the
// question that is asked and its answers are.
import { useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { CardMeta } from "@waifucave/moss-plugin-sdk";
import { card, fakeApi, fakeApprovals, fakeCore, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { SettingsCards } from "../../../../plugins/moss/plugins/settings/client/SettingsCards";
import { SettingsFrame } from "../../../../plugins/moss/plugins/settings/client/SettingsFrame";
import { Strip } from "../../../moss/src/window/cards/CardFrame";
import type { CardRow } from "../../../moss/src/shared/view";

/** `whole`: MOSS Code draws it as its whole page. `high`: how high its page says it is, one after the other. */
export interface Asked { id: string; whole?: boolean; high: number[] }
export interface Case { app: "code" | "moss"; layer: "settings" | "window"; cards: Asked[] }
export interface Place { asked: string[]; top: number; bottom: number; reached: boolean; window: number }

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const heights = new Set<(id: string, h: number) => void>();
const frame = (id: string) => `data:text/html,<p>${id}</p>`;
Object.assign(window, { moss: new Proxy({ cardFrame: async (id: string) => frame(id), onCardHeight: (fn: (id: string, h: number) => void) => { heights.add(fn); return () => heights.delete(fn); } } as Record<string, unknown>,
  { get: (o, key: string) => o[key] ?? (key.startsWith("on") ? () => () => {} : async () => undefined) }) });

const frameOf = { title: "Settings", closeLabel: "Close", onClose: () => {}, navLabel: "Sections", tabs: [], current: "", onPick: () => {}, pageLabel: "Plugins" };
const LONG = Array.from({ length: 60 }, (_, i) => `It may do thing number ${i + 1} on your environments.`).join(" ");

let root: Root | undefined;
async function play(c: Case): Promise<Place> {
  root?.unmount();
  const at = document.querySelector("#root")!;
  root = createRoot(at);
  const meta = (a: Asked, i: number): CardMeta => card(a.id, { kind: "plugin-ok", issuedAt: Date.now() + 5 + i, ...(a.whole ? { boxes: true } : {}) });
  const row = (a: Asked): CardRow => ({ id: a.id, kind: "plugin-ok", mine: true, place: "strip" });
  const approvals = fakeApprovals([]);
  let show: (n: number) => void = () => {};
  if (c.app === "code") {
    const runtime = runtimeWith({
      spot: () => undefined, entries: [], component: () => undefined, api: () => fakeApi({}), core: () => fakeCore({}), approvals,
      sealedText: (_id: string, element: string) => (element === "field:title" ? "Add this plugin?" : element === "field:what" ? LONG : element === "field:source" ? "You added it in the app." : element.startsWith("button:") ? "Yes" : undefined),
    } as never);
    root.render(<div className="cl-window"><div className="cl-window__dialog"><TestLayer runtime={runtime}>
      {c.layer === "settings" ? <SettingsFrame {...frameOf} root={{ "data-code-settings": true } as never} above={<SettingsCards />}>{null}</SettingsFrame>
        : <div className="cl-settings__alone" data-code-settings=""><SettingsCards only={c.cards.map((x) => x.id)} /></div>}
    </TestLayer></div></div>);
    show = (n) => approvals.set(c.cards.slice(0, n).map(meta));
  } else {
    const Moss = () => {
      const [n, setN] = useState(0);
      show = setN;
      const cards = c.cards.slice(0, n).map(row), strip = <Strip newest cards={cards} botName={() => undefined} onOpen={() => {}} />;
      if (n === 0) return null;
      return c.layer === "settings" ? <div className="settings-layer"><SettingsFrame {...frameOf} backLabel="Back">{null}</SettingsFrame><div className="dialog-cards" data-dialog-cards="">{strip}</div></div>
        : <div className="dialog-cards dialog-cards--window" data-dialog-cards="window">{strip}</div>;
    };
    root.render(<Moss />);
  }
  await wait(60);
  /** What a card's page says of its height, as the app hands it on. */
  const says = (id: string, height: number) => {
    if (c.app === "moss") { for (const f of heights) f(id, height); return; }
    const own = document.querySelector<HTMLIFrameElement>(`[data-moss-card="${id}"] iframe[data-moss-sealed="own"]`);
    if (own !== null) window.dispatchEvent(new MessageEvent("message", { data: { mossSealedSize: { height } }, source: own.contentWindow }));
  };
  // One after the other, each as high as its page says it first is; then the heights change.
  for (let i = 0; i < c.cards.length; i++) { show(i + 1); await wait(250); says(c.cards[i]!.id, c.cards[i]!.high[0]!); await wait(60); }
  for (let k = 1; k < Math.max(...c.cards.map((x) => x.high.length)); k++) { for (const x of c.cards) if (x.high[k] !== undefined) says(x.id, x.high[k]!); await wait(60); }
  await wait(250);
  const asked = c.app === "code" ? [...document.querySelectorAll<HTMLElement>("[data-moss-card]")] : [...document.querySelectorAll<HTMLElement>(".strip__item:not([data-folded]) [data-card]")];
  const seen = asked.filter((e) => e.getClientRects().length > 0), newest = seen.find((e) => (e.dataset["mossCard"] ?? e.dataset["card"]) === c.cards.at(-1)!.id);
  const part = (which: string) => newest?.querySelector(which) ?? newest?.querySelector("iframe");
  const top = part(".cl-settings__card-head")?.getBoundingClientRect(), foot = part(".cl-settings__card-buttons")?.getBoundingClientRect();
  // (A press at the answers reaches them: nothing cuts them off or lies over them.)
  const hit = foot === undefined ? null : document.elementFromPoint(foot.left + foot.width / 2, foot.bottom - 6);
  return { asked: seen.map((e) => (e.dataset["mossCard"] ?? e.dataset["card"])!), top: top?.top ?? -1, bottom: foot?.bottom ?? -1, reached: hit !== null && newest?.contains(hit) === true, window: innerHeight };
}
Object.assign(window, { play });
