// The PluginRegistry conformance suite (review S15). `runPluginRegistryConformance(make)` registers every case against the
// implementation `make` builds; `tests/plugin-registry.test.ts` runs it against FakePluginRegistry, and the lane that writes the real
// one runs it there through a harness with the same drivers. What it pins:
// states, children, waiting points and spots, unique
// entry ids and namespaces, private points, the catalog's declarations, the OK bound to a tree hash, and the order
// changes arrive in.
import { describe, expect, test } from "bun:test";
import { type FakePluginRegistry, type FakePluginInput, type FakePluginRegistryOptions } from "../fakes/plugin-registry";
import { UNIQUE_ENTRY_FIELD, type RegistryChange } from "../plugin-registry";
import type { Manifest } from "../sdk-types";

/** What the suite drives: the contract and the fake's own drivers (what a test does to the world around it),
 *  as public members, so a real implementation's harness can provide them. */
export type PluginRegistryHarness = Pick<FakePluginRegistry, keyof FakePluginRegistry>;
/** Builds the implementation under test from the options the fake takes. */
export type PluginRegistryFactory = (opts: Omit<FakePluginRegistryOptions, "catalog">) => PluginRegistryHarness;

export function runPluginRegistryConformance(makeRaw: PluginRegistryFactory): void {
  // Only `approved: true` approves (lane J's question: nothing arrives OK'd by default). The cases seed folders that
  // were OK'd before, so a seeded plugin says so unless it says `approved: false`; a later put keeps what the records
  // say, or for a plugin never seen, waits for its OK, as each case states.
  const seeded = (p: FakePluginInput): FakePluginInput => (p.approved === undefined ? { ...p, approved: true } : p);
  const make: PluginRegistryFactory = (opts) => {
    const reg = makeRaw({ ...opts, ...(opts.plugins ? { plugins: opts.plugins.map(seeded) } : {}) });
    const put = reg.put.bind(reg);
    // A plugin put for the first time in a case is a folder the case means as OK'd too (an install with its OK).
    reg.put = (p: FakePluginInput) => put(reg.get(p.id) === undefined ? seeded(p) : p);
    return reg;
  };
  const m = (over: Partial<Manifest> = {}): Manifest => ({ manifest: 1, name: "A plugin", ...over });
  const hashOf = (reg: PluginRegistryHarness, id: string) => reg.get(id)!.treeHash!;

  const pill: FakePluginInput = {
    id: "pill",
    manifest: m({
      name: "Pill",
      client: { entry: "client/index.tsx" },
      contributes: {
        ui: [{ spot: "app.surface", id: "pill", component: "Pill", declares: { "pill.target": { shape: "list", props: {}, doc: "A target of the pill" } } }],
      },
    }),
  };
  const usageTab: FakePluginInput = {
    id: "usage-tab",
    manifest: m({ name: "Usage tab", client: { entry: "client/index.tsx" }, contributes: { ui: [{ spot: "pill.target", id: "usage", component: "UsageTab" }] } }),
  };
  const forwarder: FakePluginInput = {
    id: "forwarder",
    manifest: m({ name: "Forwarder", host: { entry: "host/index.ts" }, contributes: { "webhook.ingress": [{ id: "waifucave", handler: "ingress" }] } }),
  };
  const webhook: FakePluginInput = {
    id: "webhook",
    manifest: m({
      name: "Webhook trigger",
      host: { entry: "host/index.ts", declares: { "webhook.ingress": { shape: "list", fields: { type: "object" }, doc: "Ways in for webhooks" } } },
      contributes: { triggers: [{ type: "webhook", title: "Webhook", handler: "arm" }] },
    }),
  };

  describe("PluginRegistry: states", () => {
    test("a found plugin waits for its OK; approving runs it; refusing keeps it off until its folder changes", async () => {
      const reg = make({ plugins: [{ ...webhook, approved: false }] });
      expect(reg.get("webhook")).toMatchObject({ state: "found", reason: "waiting for your OK" });
      expect(reg.entries("triggers")).toEqual([]);
      await reg.refuse("webhook");
      expect(reg.get("webhook")?.state).toBe("refused");
      reg.put(webhook);
      expect(reg.get("webhook")?.state).toBe("refused");
      reg.put({ ...webhook, manifest: { ...webhook.manifest, version: "1.0.1" } });
      expect(reg.get("webhook")?.state).toBe("found");
      expect(await reg.approve("webhook", hashOf(reg, "webhook"))).toBe("approved");
      expect(reg.get("webhook")?.state).toBe("running");
      expect(reg.entries("triggers").map((c) => [c.entryId, c.state])).toEqual([["webhook", "active"]]);
    });

    test("invalid and stopped plugins say why, and contribute nothing", () => {
      const reg = make({
        plugins: [{ ...webhook, invalid: "needs a newer MOSS (plugin API ^2.0.0)" }],
      });
      expect(reg.get("webhook")).toMatchObject({ state: "invalid", reason: "needs a newer MOSS (plugin API ^2.0.0)", manifest: undefined });
      expect(reg.entries("triggers")).toEqual([]);
      const ok = make({ plugins: [webhook] });
      ok.setStopped("webhook", "crashed 3 times in 10 minutes");
      expect(ok.get("webhook")).toMatchObject({ state: "stopped", reason: "plugin stopped: crashed 3 times in 10 minutes" });
      ok.setStopped("webhook", null);
      expect(ok.get("webhook")?.state).toBe("running");
    });

    test("a child switches by itself, and its parent's switch turns it off", async () => {
      const parent: FakePluginInput = { id: "luna", manifest: m({ id: "luna", name: "Luna", version: "1.2.0", contributes: { bot: { name: "Luna", instructions: "bot/instructions.md" } } }) };
      const child: FakePluginInput = { id: "luna/tarot", manifest: m({ name: "Tarot", contributes: { commands: [{ name: "draw", description: "Draw", handler: "draw" }] } }) };
      const reg = make({ plugins: [parent, child] });
      expect(reg.get("luna")).toMatchObject({ children: ["luna/tarot"], state: "running" });
      expect(reg.get("luna/tarot")).toMatchObject({ parent: "luna", version: "1.2.0", namespace: "luna", state: "running" });
      expect(reg.entries("commands").map((c) => c.entryId)).toEqual(["luna.draw"]);
      await reg.setEnabled("luna", false);
      expect(reg.get("luna/tarot")).toMatchObject({ state: "off", reason: "its parent is off", enabled: true });
      await reg.setEnabled("luna", true);
      await reg.setEnabled("luna/tarot", false);
      expect(reg.get("luna/tarot")?.state).toBe("off");
      expect(reg.get("luna")?.state).toBe("running");
    });

    test("one OK covers a plugin and its children, with a checkbox each", async () => {
      const reg = make({
        plugins: [
          { id: "pack", manifest: m({ name: "Pack" }), approved: false },
          { id: "pack/luna", manifest: m({ name: "Luna" }) },
          { id: "pack/sol", manifest: m({ name: "Sol" }) },
        ],
      });
      expect(reg.list().map((p) => p.state)).toEqual(["found", "found", "found"]);
      expect(await reg.approve("pack", hashOf(reg, "pack"), { "pack/sol": false })).toBe("approved");
      expect(reg.list().map((p) => [p.id, p.state])).toEqual([["pack", "running"], ["pack/luna", "running"], ["pack/sol", "off"]]);
    });

    test("the OK is bound to the tree the card showed: a changed folder refuses it (review S7)", async () => {
      const reg = make({ plugins: [{ ...webhook, approved: false }] });
      const shown = hashOf(reg, "webhook");
      reg.put({ ...webhook, approved: false, manifest: { ...webhook.manifest, capabilities: ["files"] } });
      expect(await reg.approve("webhook", shown)).toBe("changed");
      expect(reg.get("webhook")?.state).toBe("found");
      expect(await reg.approve("webhook", hashOf(reg, "webhook"))).toBe("approved");
      expect(reg.get("webhook")).toMatchObject({ state: "running", okHash: hashOf(reg, "webhook") });
    });

    test("after its OK, a change that asks again waits; a data edit applies; card styling waits alone (§5.6)", async () => {
      const reg = make({ plugins: [webhook] });
      const first = hashOf(reg, "webhook");
      reg.put({ ...webhook, manifest: { ...webhook.manifest, capabilities: ["files"] } });
      expect(reg.get("webhook")).toMatchObject({ state: "found", okHash: first });
      expect(await reg.approve("webhook", hashOf(reg, "webhook"))).toBe("approved");
      reg.put({ ...webhook, manifest: { ...webhook.manifest, description: "Edited" }, change: "applies" });
      expect(reg.get("webhook")).toMatchObject({ state: "running", okHash: hashOf(reg, "webhook") });
      const okd = hashOf(reg, "webhook");
      reg.put({ ...webhook, manifest: { ...webhook.manifest, description: "Restyled" }, change: "card-styling" });
      expect(reg.get("webhook")).toMatchObject({ state: "running", okHash: okd, cardStylingHeld: true });
      expect(await reg.approve("webhook", hashOf(reg, "webhook"))).toBe("approved");
      expect(reg.get("webhook")?.cardStylingHeld).toBeUndefined();
    });

    test("a child whose manifest says enabledByDefault: false starts off", () => {
      const reg = make({ plugins: [{ id: "suite", manifest: m() }, { id: "suite/extra", manifest: m({ enabledByDefault: false }) }] });
      expect(reg.get("suite/extra")?.state).toBe("off");
    });

    test("a plugin that may contain adult content stays off until the user confirms they are 18 or older", () => {
      const reg = make({ plugins: [{ id: "spicy", manifest: m({ adult: true }) }, { id: "spicy/part", manifest: m() }] });
      expect(reg.get("spicy")?.state).toBe("off");
      expect(reg.get("spicy/part")?.state).toBe("off");
      reg.confirmAdult();
      expect(reg.get("spicy")?.state).toBe("running");
    });

    test("an install from anywhere lands found with its sealed OK card, and nothing runs before its yes (F-M2's review, S1)", async () => {
      const reg = make({ plugins: [{ ...webhook, approved: false }, { ...pill, approved: false }, { id: "deck", manifest: m({ name: "Deck" }), approved: false }, { ...forwarder, approved: false }] });
      // The app's index, the CLI, a bot, a paste: each raises the same kind of card, and none is the OK.
      const ids = ["webhook", "pill", "deck", "forwarder"] as const;
      const froms = ["app", "cli", "bot", "layer"] as const;
      const cards: string[] = [];
      for (const [i, id] of ids.entries()) {
        const r = await reg.installed(id, froms[i]!);
        expect([id, r]).toEqual([id, { state: "found", card: expect.any(String) }]);
        cards.push(r.card!);
      }
      expect(reg.okCards()).toEqual(ids.map((id, i) => ({ id, card: cards[i]!, treeHash: hashOf(reg, id) })));
      for (const id of ids) expect([id, reg.get(id)?.state]).toEqual([id, "found"]);
      expect(reg.entries("triggers")).toEqual([]);
      expect(reg.entries("webhook.ingress")).toEqual([]);
      // Only the user's yes on the card loads it.
      expect(await reg.approve("pill", hashOf(reg, "pill"))).toBe("approved");
      expect(reg.get("pill")?.state).toBe("running");
      expect(reg.okCards().map((c) => c.id)).toEqual(["webhook", "deck", "forwarder"]);
      // An install of a plugin already OK'd for this tree raises no card.
      expect(await reg.installed("pill", "cli")).toEqual({ state: "running" });
    });

    test("a plugin's granted capabilities are its OK's: none before it, after a refusal or when invalid (F-M3's text gate)", async () => {
      const withCaps = { ...webhook, manifest: { ...webhook.manifest, capabilities: ["conversation.read", "files"] } };
      const reg = make({ plugins: [{ ...withCaps, approved: false }, { id: "gone", manifest: m({ name: "Gone", capabilities: ["files"] }), invalid: "no manifest format" }] });
      expect(reg.get("webhook")).toMatchObject({ state: "found", capabilities: ["conversation.read", "files"], granted: [] });
      expect(reg.get("gone")).toMatchObject({ capabilities: ["files"], granted: [] });
      await reg.approve("webhook", hashOf(reg, "webhook"));
      expect(reg.get("webhook")).toMatchObject({ state: "running", granted: ["conversation.read", "files"] });
      // Switched off by the user, it keeps what was granted; a new capability waits for a new OK, granting nothing.
      await reg.setEnabled("webhook", false);
      expect(reg.get("webhook")?.granted).toEqual(["conversation.read", "files"]);
      await reg.setEnabled("webhook", true);
      reg.put({ ...withCaps, manifest: { ...withCaps.manifest, capabilities: ["conversation.read", "files", "network:api.example.com"] } });
      expect(reg.get("webhook")).toMatchObject({ state: "found", granted: [] });
      await reg.refuse("webhook");
      expect(reg.get("webhook")?.granted).toEqual([]);
    });

    test("switching a found plugin on raises its OK card and never loads it; the switch refuses what can't run (S2)", async () => {
      const reg = make({
        plugins: [
          { ...webhook, approved: false },
          { ...pill },
          { id: "moss", manifest: m({ name: "MOSS" }), source: "bundled" },
          { id: "bad", manifest: m({ name: "Bad" }), invalid: "no manifest format" },
          { id: "no", manifest: m({ name: "No" }), approved: false },
        ],
      });
      const first = await reg.setEnabled("webhook", true);
      expect(first).toEqual({ applied: false, card: expect.any(String) });
      expect(await reg.setEnabled("webhook", true)).toEqual(first); // the same card while it waits
      expect(reg.get("webhook")?.state).toBe("found");
      expect(reg.entries("triggers")).toEqual([]);
      // A plugin OK'd and only switched off comes back on at once.
      expect(await reg.setEnabled("pill", false)).toEqual({ applied: true });
      expect(reg.get("pill")?.state).toBe("off");
      expect(await reg.setEnabled("pill", true)).toEqual({ applied: true });
      expect(reg.get("pill")?.state).toBe("running");
      // Refused: refused and invalid plugins, either way, and switching MOSS's own plugin off.
      await reg.refuse("no");
      for (const [id, on] of [["bad", true], ["bad", false], ["no", true], ["no", false], ["moss", false]] as const) {
        const code = await reg.setEnabled(id, on).then(() => "ok", (e: { code?: string }) => e.code);
        expect([id, on, code]).toEqual([id, on, "refused"]);
      }
      expect(await reg.setEnabled("moss", true)).toEqual({ applied: true });
      expect(reg.get("moss")?.state).toBe("running");
    });
  });

  describe("PluginRegistry: points", () => {
    test("an entry for a missing point waits, and starts when a plugin declares it", () => {
      const reg = make({ plugins: [forwarder] });
      expect(reg.entries("webhook.ingress")).toMatchObject([{ state: "waiting", reason: "waiting for `webhook.ingress`" }]);
      expect(reg.get("forwarder")).toMatchObject({ state: "waiting", waitingFor: ["webhook.ingress"] });
      reg.put(webhook);
      expect(reg.entries("webhook.ingress")).toMatchObject([{ state: "active", entryId: "waifucave" }]);
      expect(reg.get("forwarder")?.state).toBe("running");
      expect(reg.points().find((p) => p.name === "webhook.ingress")).toMatchObject({ declaredBy: { pluginId: "webhook", ref: "host" }, spot: false, active: true });
    });

    test("a UI spot exists while the entry that declares it is active; the app's own spots always do", () => {
      const reg = make({ plugins: [usageTab] });
      expect(reg.entries("ui")).toMatchObject([{ state: "waiting", reason: "waiting for `pill.target`" }]);
      reg.put(pill);
      expect(reg.entries("ui").map((c) => [c.pluginId, c.state])).toEqual([["usage-tab", "active"], ["pill", "active"]]);
      expect(reg.points().find((p) => p.name === "pill.target")).toMatchObject({ spot: true, declaredBy: { pluginId: "pill", ref: "ui/0" } });
    });

    test("an entry for a point nothing shows any more waits for nothing: its plugin runs, and a plugin that declares the point has it", () => {
      const old: FakePluginInput = { id: "old-tab", manifest: m({ name: "Old tab", client: { entry: "client/index.tsx" }, contributes: { ui: [{ spot: "island.tab", id: "old", component: "Old" }] } }) };
      const reg = make({ plugins: [old] });
      expect(reg.get("old-tab")).toMatchObject({ state: "running" });
      expect(reg.get("old-tab")?.waitingFor).toBeUndefined();
      expect(reg.entries("ui")).toMatchObject([{ state: "off", reason: "nothing shows it any more" }]);
      reg.put({ id: "bar", manifest: m({ name: "Bar", client: { entry: "client/index.tsx" }, contributes: { ui: [{ spot: "app.surface", id: "bar", component: "Bar", declares: { "island.tab": { shape: "list", props: {}, doc: "A tab of the bar" } } }] } }) });
      expect(reg.entries("ui").map((c) => [c.pluginId, c.state])).toEqual([["old-tab", "active"], ["bar", "active"]]);
    });

    test("dependents stop before their declarer, and start after it", async () => {
      const reg = make({ plugins: [pill, usageTab] });
      const changes: RegistryChange[] = [];
      reg.watch((c) => changes.push(c));
      await reg.setEnabled("pill", false);
      expect(changes).toEqual([
        { type: "entries", point: "ui" },
        { type: "plugin", id: "usage-tab", state: "waiting" },
        { type: "plugin", id: "pill", state: "off" },
      ]);
      changes.length = 0;
      await reg.setEnabled("pill", true);
      expect(changes[0]).toMatchObject({ type: "plugin", id: "pill" });
      expect(changes.at(-1)).toEqual({ type: "entries", point: "ui" });
    });

    test("a well-known name is recorded with the catalog's declaration, whatever its declarer wrote (review S2)", () => {
      const view: FakePluginInput = {
        id: "conversation-view",
        manifest: m({ client: { entry: "c.tsx" }, contributes: { ui: [{ spot: "app.surface", id: "tab", component: "Tab", declares: { "conversation.message": { shape: "keyed", props: {} } } }] } }),
      };
      const reg = make({ plugins: [view] });
      const point = reg.points().find((p) => p.name === "conversation.message")!;
      expect(point).toMatchObject({ spot: true, shape: "keyed", decl: { keep: ["approval"], needs: ["sessions.read"] } });
      expect(point.decl?.props).toMatchObject({ type: "object" });
    });

    test("a private point takes entries only from its declarer's own tree", () => {
      const luna: FakePluginInput = {
        id: "luna",
        manifest: m({ client: { entry: "c.tsx" }, contributes: { ui: [{ spot: "app.surface", id: "tab", component: "Tab", declares: { "luna.deck": { shape: "list", props: {}, private: true } } }] } }),
      };
      const own: FakePluginInput = { id: "luna/cards", manifest: m({ client: { entry: "c.tsx" }, contributes: { ui: [{ spot: "luna.deck", id: "c", component: "C" }] } }) };
      const stranger: FakePluginInput = { id: "sol", manifest: m({ client: { entry: "c.tsx" }, contributes: { ui: [{ spot: "luna.deck", id: "s", component: "S" }] } }) };
      const reg = make({ plugins: [luna, own, stranger] });
      expect(reg.entries("ui").filter((c) => c.value && (c.value as { spot: string }).spot === "luna.deck").map((c) => [c.pluginId, c.state, c.reason])).toEqual([
        ["luna/cards", "active", undefined],
        ["sol", "refused", "`luna.deck` is private to `luna`"],
      ]);
    });

    test("a second declarer of a point that isn't a spot waits until the user picks", () => {
      const other: FakePluginInput = { ...webhook, id: "webhook2" };
      const reg = make({ plugins: [webhook, other] });
      const decls = reg.points().filter((p) => p.name === "webhook.ingress");
      expect(decls.map((d) => [typeof d.declaredBy === "object" ? d.declaredBy.pluginId : d.declaredBy, d.active])).toEqual([["webhook", true], ["webhook2", false]]);
    });
  });

  describe("PluginRegistry: entry ids", () => {
    const fish = (id: string): FakePluginInput => ({
      id,
      manifest: m({ host: { entry: "host/index.ts" }, contributes: { computerProviders: [{ id: "fish", name: "Fish", auth: [], handler: "provide" }] } }),
    });

    test("the plugin enabled first keeps an id; only the clashing entry is refused, and gets it once the first is off", async () => {
      const reg = make({ plugins: [fish("fish-audio"), fish("fish-copy")] });
      expect(reg.entries("computerProviders").map((c) => [c.pluginId, c.state, c.reason])).toEqual([
        ["fish-audio", "active", undefined],
        ["fish-copy", "refused", "`fish` is taken by `fish-audio`"],
      ]);
      expect(reg.get("fish-copy")?.state).toBe("running");
      await reg.setEnabled("fish-audio", false);
      expect(reg.entries("computerProviders").map((c) => [c.pluginId, c.state])).toEqual([["fish-copy", "active"]]);
    });

    test("commands are unique within a namespace, not across them", () => {
      const cmd = (id: string, namespace?: string): FakePluginInput => ({
        id, manifest: m({ ...(namespace ? { namespace } : {}), host: { entry: "h.ts" }, contributes: { commands: [{ name: "go", description: "Go", handler: "go" }] } }),
      });
      const reg = make({ plugins: [cmd("aa"), cmd("bb"), cmd("cc", "bb")] });
      expect(reg.entries("commands").map((c) => [c.entryId, c.state])).toEqual([["aa.go", "active"], ["bb.go", "active"]]);
      // One enabled plugin per namespace (§6.7): the later one stays off and says whose it is.
      expect(reg.get("cc")).toMatchObject({ state: "off", reason: "the namespace `bb` is `bb`'s" });
    });

    test("a namespace frees up when the plugin using it goes off", async () => {
      const reg = make({ plugins: [{ id: "aa", manifest: m() }, { id: "cc", manifest: m({ namespace: "aa" }) }] });
      expect(reg.get("cc")?.state).toBe("off");
      await reg.setEnabled("aa", false);
      expect(reg.get("cc")?.state).toBe("running");
    });

    test("entries carry their manifest place, key and value", () => {
      const reg = make({ plugins: [{ id: "blender", manifest: m({ contributes: { mcpServers: { blender: { type: "stdio", command: "uvx", args: ["blender-mcp"] } } } }) }] });
      expect(reg.entries("mcpServers")).toEqual([{ point: "mcpServers", pluginId: "blender", ref: "mcpServers/blender", entryId: "blender", value: { type: "stdio", command: "uvx", args: ["blender-mcp"], name: "blender" }, state: "active" }]);
    });
  });
}
