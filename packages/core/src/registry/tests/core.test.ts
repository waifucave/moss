// The registry's state machine against the PluginRegistry conformance suite, and what its records keep across a
// restart: OKs, refusals, switches and the synced list's order.
import { describe, expect, test } from "bun:test";
import { catalogPointDecl } from "@waifucave/moss-plugin-sdk";
import { runPluginRegistryConformance } from "../../contracts/conformance/plugin-registry";
import type { Manifest } from "../../contracts/sdk-types";
import { RegistryCore, type OkCardRaiser } from "../core";
import { memoryRegistryStore } from "../state";

runPluginRegistryConformance((opts) => {
  const reg = new RegistryCore({ catalog: catalogPointDecl, store: memoryRegistryStore({ adult: opts.adultConfirmed ?? false }) });
  reg.putAll(opts.plugins ?? []);
  return reg;
});

const m = (over: Partial<Manifest> = {}): Manifest => ({ manifest: 1, name: "A plugin", ...over });

describe("RegistryCore: nothing is approved by default (lane J's question)", () => {
  test("a plugin put with no `approved` and no record waits for its OK; only `approved: true` approves", () => {
    const reg = new RegistryCore({ catalog: catalogPointDecl, store: memoryRegistryStore() });
    reg.putAll([
      { id: "found", manifest: m({ name: "Found" }), treeHash: "sha256:f" },
      { id: "bundled", manifest: m({ name: "Bundled" }), treeHash: "sha256:b", approved: true },
    ]);
    expect(reg.list().map((r) => [r.id, r.state])).toEqual([["found", "found"], ["bundled", "running"]]);
    expect(reg.get("found")?.okHash).toBeUndefined();
  });

  test("a child is covered by its parent's OK of the same tree, never by default", async () => {
    const reg = new RegistryCore({ catalog: catalogPointDecl, store: memoryRegistryStore() });
    reg.putAll([{ id: "pack", manifest: m({ name: "Pack" }), treeHash: "sha256:1", approved: false }]);
    expect(await reg.approve("pack", "sha256:1")).toBe("approved");
    // A new child folder: the tree changed. A change that asks again leaves the child waiting with its parent.
    reg.putAll([
      { id: "pack", manifest: m({ name: "Pack" }), treeHash: "sha256:2", change: "asks-again" },
      { id: "pack/new", manifest: m({ name: "New" }), treeHash: "sha256:2" },
    ]);
    expect([reg.get("pack")?.state, reg.get("pack/new")?.state]).toEqual(["found", "found"]);
    // The OK of that tree covers it.
    expect(await reg.approve("pack", "sha256:2")).toBe("approved");
    expect(reg.get("pack/new")?.state).toBe("running");
    // A change that applies keeps the tree OK'd: a child new in it comes under that OK.
    reg.putAll([
      { id: "pack", manifest: m({ name: "Pack" }), treeHash: "sha256:3", change: "applies" },
      { id: "pack/new", manifest: m({ name: "New" }), treeHash: "sha256:3" },
      { id: "pack/data", manifest: m({ name: "Data" }), treeHash: "sha256:3" },
    ]);
    expect([reg.get("pack")?.state, reg.get("pack/data")?.state]).toEqual(["running", "running"]);
  });
});

describe("RegistryCore: its records", () => {
  test("an OK, a refusal and a switch survive a restart; a refused tree stays refused until it changes", async () => {
    const store = memoryRegistryStore();
    const a = new RegistryCore({ catalog: catalogPointDecl, store });
    a.putAll([
      { id: "tarot", manifest: m({ name: "Tarot" }), treeHash: "sha256:1", approved: false },
      { id: "luna", manifest: m({ name: "Luna" }), treeHash: "sha256:2", approved: false },
      { id: "fish", manifest: m({ name: "Fish" }), treeHash: "sha256:3", approved: true },
    ]);
    expect(await a.approve("tarot", "sha256:1")).toBe("approved");
    await a.refuse("luna");
    await a.setEnabled("fish", false);
    expect(store.state.order).toEqual(["tarot", "luna", "fish"]);

    const b = new RegistryCore({ catalog: catalogPointDecl, store });
    b.putAll([
      { id: "fish", manifest: m({ name: "Fish" }), treeHash: "sha256:3" },
      { id: "luna", manifest: m({ name: "Luna" }), treeHash: "sha256:2" },
      { id: "tarot", manifest: m({ name: "Tarot" }), treeHash: "sha256:1" },
    ]);
    expect(b.list().map((r) => [r.id, r.state])).toEqual([["tarot", "running"], ["luna", "refused"], ["fish", "off"]]);
    b.put({ id: "luna", manifest: m({ name: "Luna" }), treeHash: "sha256:2b" });
    expect(b.get("luna")?.state).toBe("found");
    // Changed while the core was down: a change that asks again waits for a new OK; a data edit applies.
    const c = new RegistryCore({ catalog: catalogPointDecl, store });
    c.putAll([{ id: "tarot", manifest: m({ name: "Tarot" }), treeHash: "sha256:1c", change: "asks-again" }]);
    expect(c.get("tarot")?.state).toBe("found");
    const d = new RegistryCore({ catalog: catalogPointDecl, store });
    d.putAll([{ id: "tarot", manifest: m({ name: "Tarot" }), treeHash: "sha256:1d", change: "applies" }]);
    expect(d.get("tarot")).toMatchObject({ state: "running", okHash: "sha256:1d" });
  });

  test("the OK card's answer approves the tree it showed, with the children checked; a deny refuses", async () => {
    const answers: ((a: { approved: boolean; children?: readonly string[] }) => void)[] = [];
    const shown: { id: string; treeHash: string; children: { id: string; checked: boolean }[] }[] = [];
    const cards: OkCardRaiser = { raise: (req, answered) => (shown.push(req), answers.push(answered), `card_ok${shown.length}`) };
    const reg = new RegistryCore({ catalog: catalogPointDecl, store: memoryRegistryStore(), cards });
    reg.putAll([
      { id: "pack", manifest: m({ name: "Pack" }), treeHash: "sha256:p", approved: false },
      { id: "pack/a", manifest: m({ name: "A" }), treeHash: "sha256:p", approved: false },
      { id: "pack/b", manifest: m({ name: "B" }), treeHash: "sha256:p", approved: false },
      { id: "other", manifest: m({ name: "Other" }), treeHash: "sha256:o", approved: false },
    ]);
    expect(await reg.installed("pack", "app")).toEqual({ state: "found", card: "card_ok1" });
    expect(shown[0]).toMatchObject({ id: "pack", treeHash: "sha256:p", children: [{ id: "pack/a", checked: true }, { id: "pack/b", checked: true }] });
    answers[0]!({ approved: true, children: ["pack/b"] });
    await Bun.sleep(0);
    expect(reg.list().filter((r) => r.id.startsWith("pack")).map((r) => [r.id, r.state])).toEqual([["pack", "running"], ["pack/a", "off"], ["pack/b", "running"]]);
    expect((await reg.setEnabled("other", true)).applied).toBe(false);
    answers[1]!({ approved: false });
    await Bun.sleep(0);
    expect(reg.get("other")?.state).toBe("refused");
  });

  // An answer that carries no list ticked none: never the engine's own defaults, which the person may never have seen drawn.
  test.each([
    ["no list", undefined, []],
    ["an empty list", [] as string[], []],
    ["a partial list", ["pack/b"], ["pack/b"]],
  ])("a card with children: an answer with %s runs only the ticked ones (the parent still runs)", async (_name, ticked, running) => {
    let answer: ((a: { approved: boolean; children?: readonly string[] }) => void) | undefined;
    const cards: OkCardRaiser = { raise: (_req, answered) => { answer = answered; return "card_okx"; } };
    const reg = new RegistryCore({ catalog: catalogPointDecl, store: memoryRegistryStore(), cards });
    reg.putAll([
      { id: "pack", manifest: m({ name: "Pack" }), treeHash: "sha256:p", approved: false },
      { id: "pack/a", manifest: m({ name: "A" }), treeHash: "sha256:p", approved: false },
      { id: "pack/b", manifest: m({ name: "B" }), treeHash: "sha256:p", approved: false },
    ]);
    await reg.installed("pack", "app");
    answer!({ approved: true, ...(ticked === undefined ? {} : { children: ticked }) });
    await Bun.sleep(0);
    expect(reg.list().filter((r) => r.id.startsWith("pack/") && r.state === "running").map((r) => r.id)).toEqual(running);
    expect(reg.get("pack")?.state).toBe("running");
  });
});

test("a point owner supplies the installed filler’s label, even on a catalog point", () => {
  const reg = new RegistryCore({ catalog: catalogPointDecl, store: memoryRegistryStore() });
  reg.putAll([
    { id: "meter", approved: true, treeHash: "sha256:m", manifest: m({ host: { entry: "host.js", declares: { "usage.sources": { shape: "list", label: { en: "Reading", ja: "測定値" } } } } }) },
    { id: "report", approved: true, treeHash: "sha256:r", manifest: m({ contributes: { "usage.sources": [{ id: "x" }] } as Manifest["contributes"] }) },
  ]);
  expect(reg.get("report")?.labels).toEqual(["Reading"]);
});
