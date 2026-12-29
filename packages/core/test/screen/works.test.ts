// Who uses which computer, told between the person's environments (screen/works.ts): over a link of this file's own, with no engine and no network.
import { describe, expect, test } from "bun:test";
import { LINK_FEATURE_SCREEN_WORK, type LinkView, type ScreenWork } from "@waifucave/moss-protocol";
import type { LinkTransport } from "../../src/contracts/link-transport";
import { keyOf, type Work, type Worker } from "../../src/screen/bot-screen";
import { deviceWord, hearsWork, ofCodeWindow, ScreenWorks, WORK_TOLD, type WorkDevice } from "../../src/screen/works";

const settle = () => Bun.sleep(5);
const DEVICES: WorkDevice[] = [
  { id: "studio", name: "Studio", kind: "desktop", os: "macos" }, { id: "attic", name: "Attic", kind: "desktop", os: "windows" }, { id: "pad", name: "Travel iPad", kind: "phone", os: "ios" }, { id: "phone", name: "Pocket iPhone", kind: "phone", os: "ios" },
];

/** Environments on one link net. `older`: those that don't know the feature. */
function net(older: readonly string[] = []) {
  const ends = new Map<string, { notify: Map<string, (p: unknown, from: string) => void>; watch: Set<(v: LinkView) => void> }>(), up = new Set<string>(), sent: [string, string, any][] = [];
  const pair = (a: string, b: string) => [a, b].sort().join();
  const view = (peer: string, on: boolean) => ({ peer, up: on, features: older.includes(peer) ? [] : [LINK_FEATURE_SCREEN_WORK] }) as unknown as LinkView;
  const end = (me: string) => {
    const mine = { notify: new Map<string, (p: unknown, from: string) => void>(), watch: new Set<(v: LinkView) => void>() };
    ends.set(me, mine);
    return {
      connect: async (peer: string) => { if (!up.has(pair(me, peer))) throw new Error("away"); return { notify: (m: string, p: unknown) => { sent.push([me, peer, p]); const q = JSON.parse(JSON.stringify(p)); queueMicrotask(() => ends.get(peer)?.notify.get(m)?.(q, me)); } }; },
      onNotify: (m: string, fn: (p: unknown, from: string) => void) => { mine.notify.set(m, fn); return () => mine.notify.delete(m); },
      watch: (fn: (v: LinkView) => void) => { mine.watch.add(fn); return () => mine.watch.delete(fn); },
      links: () => [...ends.keys()].filter((p) => p !== me && up.has(pair(me, p))).map((p) => view(p, true)),
    } as unknown as LinkTransport;
  };
  const link = (a: string, b: string, on: boolean) => { if (on) up.add(pair(a, b)); else up.delete(pair(a, b)); for (const [me, peer] of [[a, b], [b, a]] as const) for (const fn of ends.get(me)?.watch ?? []) fn(view(peer, on)); };
  return { end, link, sent, ends };
}

function environment(n: ReturnType<typeof net>, id: string, name: string, paired: (d: string) => boolean = () => true) {
  const own = new Map<string, Work>(), heard: [Worker, string, ScreenWork | null][] = [], priv: boolean[] = [], over: string[] = [];
  const works = new ScreenWorks({
    self: () => ({ device: id, computer: name }), own: () => [...own.values()], devices: () => DEVICES, computerOf: (d) => DEVICES.find((x) => x.id === d)?.name,
    changed: (who, computer, now, p) => { priv.push(p); heard.push([who, computer, now === null ? null : now(undefined)]); }, over: (s, d) => over.push(`${s} ${d}`),
  });
  works.linksUp(n.end(id), paired);
  const use = (w: Worker, now: Omit<Work, "bot" | "session"> | null) => { const was = own.get(keyOf(w))?.private; if (now === null) own.delete(keyOf(w)); else own.set(keyOf(w), { ...w, ...now }); works.worked(w, now === null ? null : { ...w, ...now }, now?.private ?? was); };
  return { works, heard, priv, over, use };
}

const S = { session: "s_1" }, NOTES = { on: "app" as const, app: "Notes", doing: "Write the list" };

describe("a use on one environment, on the others", () => {
  test("it begins, changes and ends there and here, by that environment's name; nothing of the picture itself goes along", async () => {
    const n = net(), studio = environment(n, "studio", "Studio"), attic = environment(n, "attic", "Attic");
    n.link("studio", "attic", true);
    studio.use(S, { ...NOTES, picture: 4 });
    await settle();
    expect(attic.works.list(undefined)).toEqual([{ ...S, ...NOTES, picture: 4, computer: "Studio" }]);
    expect(studio.works.list(undefined)).toEqual([{ ...S, ...NOTES, picture: 4, computer: "Studio", here: true }]);
    expect(Object.keys(n.sent.at(-1)![2].now).sort()).toEqual(["app", "doing", "on", "picture", "session"]);
    studio.use(S, null);
    await settle();
    expect([attic.works.list(undefined), attic.heard.at(-1)]).toEqual([[], [S, "Studio", null]]);
  });

  test("an environment linked later has the whole list; the link gone, it is away at once, and what ended meanwhile doesn't come back", async () => {
    const n = net(), studio = environment(n, "studio", "Studio"), attic = environment(n, "attic", "Attic");
    studio.use(S, NOTES);
    studio.use({ bot: "luna" }, { on: "browser", tab: "t_1" });
    n.link("studio", "attic", true);
    await settle();
    expect(attic.works.list(undefined).map((w) => w.session ?? w.bot).sort()).toEqual(["luna", "s_1"]);
    n.link("studio", "attic", false);
    expect(attic.works.list(undefined)).toEqual([]);
    expect(attic.heard.slice(-2).map((h) => h[2])).toEqual([null, null]);
    studio.use(S, null);
    n.link("studio", "attic", true);
    await settle();
    expect(attic.works.list(undefined).map((w) => w.bot)).toEqual(["luna"]);
  });

  test("a begin that arrives after its end changes nothing, and neither does an older list", async () => {
    const n = net(), attic = environment(n, "attic", "Attic");
    n.link("studio", "attic", true);
    const hears = (p: unknown) => n.ends.get("attic")!.notify.get(WORK_TOLD)!(p, "studio");
    hears({ n: 12, ...S, now: null });
    hears({ n: 11, ...S, now: { ...S, ...NOTES } });
    expect(attic.works.list(undefined)).toEqual([]);
    hears({ n: 14, ...S, now: { ...S, ...NOTES } });
    hears({ n: 13, list: [] });
    expect(attic.works.list(undefined)).toHaveLength(1);
    hears({ n: 15, list: [] });
    expect(attic.works.list(undefined)).toEqual([]);
  });

  test("an environment with an older MOSS is told nothing, and one that isn't the person's is not heard", async () => {
    const n = net(["attic"]), studio = environment(n, "studio", "Studio", () => true);
    const attic = environment(n, "attic", "Attic", () => false);
    n.link("studio", "attic", true);
    studio.use(S, NOTES);
    await settle();
    expect(n.sent).toEqual([]);
    n.ends.get("attic")!.notify.get(WORK_TOLD)!({ n: 1, ...S, now: { ...S, ...NOTES } }, "studio");
    expect(attic.works.list(undefined)).toEqual([]);
  });

  test("the conversation's turn over at home ends the use there", async () => {
    const n = net(), studio = environment(n, "studio", "Studio"), attic = environment(n, "attic", "Attic");
    n.link("studio", "attic", true);
    studio.use(S, NOTES);
    await settle();
    attic.works.turnOver("s_2");
    attic.works.turnOver("s_1");
    await settle();
    expect(studio.over).toEqual(["s_1 attic"]);
  });
});

describe("a private chat's use", () => {
  test("no other environment is told, not as it happens nor with the list of a new link; here it is said as a private one's, in the list only for who may know it", async () => {
    const n = net(), studio = environment(n, "studio", "Studio"), attic = environment(n, "attic", "Attic");
    n.link("studio", "attic", true);
    await settle();
    const before = n.sent.length;
    studio.use(S, { ...NOTES, private: "here" });
    n.link("studio", "attic", false);
    n.link("studio", "attic", true);
    await settle();
    expect(n.sent.slice(before).filter(([from]) => from === "studio").map(([, , p]) => p.list)).toEqual([[]]);
    expect([attic.works.list(undefined), attic.heard]).toEqual([[], []]);
    expect([studio.works.list(undefined), studio.works.list("phone"), studio.works.list("phone", () => true)]).toEqual([[], [], [{ ...S, ...NOTES, computer: "Studio", here: true }]]);
    studio.use(S, null);
    await settle();
    expect([studio.priv, studio.heard.at(-1), attic.heard]).toEqual([[true, true], [S, "Studio", null], []]);
  });

  test("the card in MOSS Code's window is of that window; a part of another program, MOSS's window and a phone are not", () => {
    const code = { role: "app", program: "code", peerPid: 11 }, moss = { role: "app", program: "moss", peerPid: 12 }, all = [code, moss, { role: "layer", peerPid: 11 }, { role: "layer", peerPid: 12 }, { role: "layer" }, { role: "remote" }] as never[];
    expect(all.map((c) => ofCodeWindow(c, all))).toEqual([true, false, true, false, false, false]);
  });

  test("one that another environment keeps is told to nobody", async () => {
    const n = net(), studio = environment(n, "studio", "Studio"), attic = environment(n, "attic", "Attic");
    n.link("studio", "attic", true);
    studio.use(S, { ...NOTES, private: "elsewhere" });
    await settle();
    expect([studio.heard, attic.heard, studio.works.list(undefined)]).toEqual([[], [], []]);
  });
});

test("the person's windows and devices are told of it, and MOSS's own parts; another plugin isn't", () => {
  expect([{ kind: "user" }, { kind: "user", device: "d_phone" }, { kind: "plugin", pluginId: "moss/screen-view" }, { kind: "plugin", pluginId: "acme/screens" }].map((c) => hearsWork(c as never))).toEqual([true, true, true, false]);
});

describe("who has it", () => {
  test("each device reads whether it is itself, on every environment; the others read which device it is", async () => {
    const n = net(), studio = environment(n, "studio", "Studio"), attic = environment(n, "attic", "Attic");
    n.link("studio", "attic", true);
    // Taken by the iPad, which is linked to Attic.
    studio.use(S, { ...NOTES, held: "pad@attic" });
    await settle();
    expect(attic.works.list("pad")[0]!.taken).toEqual({ mine: true, by: "iPad" });
    for (const list of [attic.works.list("phone"), attic.works.list(undefined), studio.works.list(undefined)]) expect(list[0]!.taken).toEqual({ by: "iPad" });
    // Taken at Attic itself: its windows are the holder.
    studio.use(S, { ...NOTES, held: "attic" });
    await settle();
    expect([attic.works.list(undefined)[0]!.taken, studio.works.list(undefined)[0]!.taken]).toEqual([{ mine: true, by: "PC" }, { by: "PC" }]);
  });

  test("a device is called by its kind, and by its name where the person has two of a kind", () => {
    expect(DEVICES.map((d) => deviceWord(d.id, DEVICES))).toEqual(["Mac", "PC", "iPad", "iPhone"]);
    expect(deviceWord("pad", [...DEVICES, { id: "pad2", name: "Kitchen iPad", kind: "phone", os: "ios" }])).toBe("Travel iPad");
    expect(deviceWord("gone", DEVICES)).toBeUndefined();
  });
});
