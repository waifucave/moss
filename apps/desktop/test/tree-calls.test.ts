import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { homedir } from "node:os";
import { MOSS_METHODS } from "@waifucave/moss-protocol";
import { LAYER_METHODS } from "../src/main/layer-links";
import { NEVER, SEND_ONLY, SETTINGS_LIST_CALLS, SETTINGS_PART, TREE_CALLS, needsOf, treeVerdict, type TreeCaller } from "../src/main/ui/tree-calls";

// F2: the door asks for capabilities, never for an id. A bundled part's are what its manifest lists (the build grants
// them), read here from its folder; any other plugin's are what a test gives it.
const BUNDLED = join(import.meta.dir, "../../../plugins/moss/plugins");
const capsCache = new Map<string, ReadonlySet<string>>();
/** A plugin that edits bots (`bots.edit`), as the bot editor the bundled tree shipped before bots left MOSS Code's window
 *  (lane MC) held: the door still serves the capability to any plugin that holds it. */
const BOT_EDITOR_CAPS: readonly string[] = ["bots.read", "approvals", "approvals.all", "bots.edit", "plugins.read"];
function capsOf(pluginId: string): ReadonlySet<string> {
  const hit = capsCache.get(pluginId);
  if (hit !== undefined) return hit;
  if (pluginId === "bot-editor") return new Set(BOT_EDITOR_CAPS);
  let caps: ReadonlySet<string> = new Set();
  if (pluginId.startsWith("moss/")) {
    try {
      caps = new Set((JSON.parse(readFileSync(join(BUNDLED, pluginId.slice("moss/".length), "moss.json"), "utf8")) as { capabilities?: string[] }).capabilities ?? []);
    } catch { /* no such bundled part */ }
  }
  capsCache.set(pluginId, caps);
  return caps;
}
const verdict = (part: string, method: string, params?: unknown) => treeVerdict(capsOf(part), method, params);
/** The devices page's calls that are the user's press (`devices.manage`); `device.pair.confirm` is not among them (it is never a page's: `NEVER`),
 *  and `device.relay.get` is a read. */
const DEVICE_CALLS = ["device.pair.begin", "device.pair.join", "device.pair.cancel", "device.revoke", "device.leave", "device.addBack", "main.set"] as const;
/** The relay's calls: their own capability, `devices.relay` (a relay sees which devices are online and can drop traffic), never `devices.manage`'s. */
const RELAY_CALLS = ["device.relay.get", "device.relay.set"] as const;

describe("the door for parts: by capability, never by id (F2)", () => {
  test("a read passes for a part whose plugin holds its capability, whichever plugin; a method the table doesn't name isn't its business", () => {
    for (const m of ["archive.history", "archive.list"]) expect(verdict("moss/archive", m)).toMatchObject({ ok: true, by: "sessions.read+conversation.read" });
    for (const m of ["plugin.list", "plugin.get", "plugin.ui"]) expect(verdict("bot-editor", m)).toMatchObject({ ok: true, by: "plugins.read" });
    expect(verdict("moss/settings", "ui.settings")).toMatchObject({ ok: true, by: "app.settings" });
    expect(verdict("bot-editor", "ui.settings")).toMatchObject({ ok: true, by: "bots.edit" });
    expect(verdict("moss/shell", "account.status")).toMatchObject({ ok: true, by: "account.read" });
    expect(verdict("bot-editor", "models.list")).toMatchObject({ ok: true, by: "bots.read" });
    // Without the capability: not a door of this table's (models.list, account.status and ui.settings aren't the layer role's).
    expect(treeVerdict(["files"], "models.list")).toMatchObject({ ok: false, owned: true, why: "models.list needs the sessions.read or bots.read capability" });
    expect(verdict("moss/conversation", "account.status")).toMatchObject({ ok: false, owned: true, why: "account.status needs the account.read capability" });
    expect(verdict("moss/conversation", "ui.settings")).toMatchObject({ ok: false, owned: true });
    expect(verdict("moss/composer", "nonsense.method")).toMatchObject({ ok: false, owned: false });
    // A third party's part with the capability passes as the bundled one does; the same id with none doesn't.
    expect(treeVerdict(["account.read"], "account.status")).toMatchObject({ ok: true });
    expect(treeVerdict(["plugins.manage"], "plugin.get")).toMatchObject({ ok: true, by: "plugins.read" });
    expect(treeVerdict([], "plugin.get")).toMatchObject({ ok: false, owned: true });
  });

  test("a write without its capability: the layer door for a method the layer role has (the core's own rules and cards), refused for any other", () => {
    for (const m of ["plugin.setEnabled", "plugin.settings.set", "ui.set", "bot.setUserLayer", "plugin.install"]) {
      expect(LAYER_METHODS.has(m)).toBe(true);
      for (const part of ["moss/conversation", "moss/sidebar"]) expect(verdict(part, m, { patch: { appearance: "dark" } })).toMatchObject({ ok: false, owned: false });
    }
    for (const m of ["tool.setPermission", "tool.setAvailability", "point.active.set", "plugin.remove", "ui.secret", "ui.pick"]) {
      const params = m === "ui.pick" ? { kind: "folder", use: "plugin.install" } : undefined;
      expect(LAYER_METHODS.has(m)).toBe(false);
      expect(verdict("moss/conversation", m, params)).toMatchObject({ ok: false, owned: true });
      expect(verdict("moss/conversation", m, params).ok === false && (verdict("moss/conversation", m, params) as { why: string }).why).toContain("capability");
    }
  });

  test("the composer's session control is not on the door: it is the composer spot's callbacks", () => {
    for (const m of ["session.setModel", "session.interrupt", "session.stop"]) expect(verdict("moss/composer", m)).toMatchObject({ ok: false, owned: true });
  });

  test("a send is never a bare call, the cards are never answered, trust-changing calls need a card", () => {
    for (const m of SEND_ONLY) expect(verdict("moss/composer", m)).toMatchObject({ ok: false, owned: true });
    for (const m of NEVER) expect(verdict("moss/settings", m)).toMatchObject({ ok: false, owned: true });
    for (const m of ["computer.setLevel"]) {
      expect(verdict("moss/settings", m)).toMatchObject({ ok: false, owned: true });
      expect(verdict("moss/composer", m)).toMatchObject({ ok: false, owned: true });
    }
  });

  test("the devices page: pairing and removing a device are the user's press under devices.manage, and no part without it gets through; confirming a pairing is no page's call at all", () => {
    // Nothing for a page to confirm: the engine raises the add card itself, with its own four words. Not this door's, whoever asks.
    expect(NEVER.has("device.pair.confirm")).toBe(true);
    for (const caps of [["devices.manage"], ["devices.manage", "devices.read", "plugins.manage"], []]) {
      expect(treeVerdict(caps, "device.pair.confirm", { pairingId: "p", words: ["a", "b", "c", "d"] })).toMatchObject({ ok: false, owned: true });
    }
    expect(Object.hasOwn(TREE_CALLS, "device.pair.confirm")).toBe(false);
    expect(TREE_CALLS["device.relay.get"]?.disposition).toBe("read");
    expect(TREE_CALLS["device.relay.set"]?.disposition).toBe("gesture");
    for (const m of DEVICE_CALLS) {
      expect(TREE_CALLS[m]?.disposition).toBe("gesture");
      // Settings holds it; the composer, the shell and a third party's plugin that doesn't ask for it do not.
      expect(verdict("moss/settings", m)).toMatchObject({ ok: true, by: "devices.manage" });
      expect(verdict("moss/composer", m)).toMatchObject({ ok: false, owned: true, why: `${m} needs the devices.manage capability` });
      expect(treeVerdict(["devices.read"], m)).toMatchObject({ ok: false, owned: true });
      expect(treeVerdict(["devices.manage"], m)).toMatchObject({ ok: true, by: "devices.manage" });
    }
  });

  test("the relay is its own capability: devices.manage opens pairing and removing and never the relay; only devices.relay chooses it, on the user's press", () => {
    for (const m of RELAY_CALLS) {
      // A plugin that may pair and remove devices, and even read and manage everything else, is refused by this door for the relay.
      for (const caps of [["devices.manage"], ["devices.manage", "devices.read", "plugins.manage", "app.settings"], ["devices.read"], []]) {
        expect(treeVerdict(caps, m)).toMatchObject({ ok: false, owned: true, why: `${m} needs the devices.relay capability` });
      }
      expect(treeVerdict(["devices.relay"], m)).toMatchObject({ ok: true, by: "devices.relay" });
      // The bundled Settings part declares it; the composer's plugin does not.
      expect(verdict("moss/settings", m)).toMatchObject({ ok: true, by: "devices.relay" });
      expect(verdict("moss/composer", m)).toMatchObject({ ok: false, owned: true });
    }
    // And the relay's capability opens nothing of pairing or removing.
    for (const m of DEVICE_CALLS) expect(treeVerdict(["devices.relay"], m)).toMatchObject({ ok: false, owned: true });
  });

  test("what the daemon doesn't serve is refused", () => {
    for (const m of ["models.catalog"]) {
      expect(verdict("moss/panel", m)).toMatchObject({ ok: false, owned: true });
    }
  });

  test("the session panels' reads: by the kind of the session named, no gesture; with neither read the layer door (the layer role's own)", () => {
    for (const m of ["session.diff", "session.outputs", "session.context", "session.connectors"]) {
      expect(TREE_CALLS[m]).toEqual({ disposition: "read", needs: ["sessions.read", "conversation.read"], byKind: true });
      expect(verdict("moss/panel", m)).toMatchObject({ ok: true });
      expect(treeVerdict(["sessions.read"], m)).toMatchObject({ ok: true });
      expect(treeVerdict([], m)).toMatchObject({ ok: false, owned: false });
    }
  });

  test.each(["session.addFolder", "session.changeFolder"])("another folder for a session (%s): main asks for it in its own dialog; the page names the session and hears the folder's name", async (method) => {
    const sent: [string, unknown][] = [];
    const go = (params: unknown, picked: string | undefined) => {
      const { r } = route({ tree: { windowId: 1, pluginId: THIRD }, caps: ["sessions.work"], method, params, gesture: true, pick: async () => picked, request: async (m, p) => { sent.push([m, p]); return m === "computer.list" ? { computers: [{ name: "Studio", link: "self" }] } : { ok: true }; } });
      return routeCall(r).catch((e: Error) => e.message);
    };
    expect(await go({ id: "s_1" }, join(homedir(), "site"))).toEqual({ name: "site" });
    expect(sent.at(-1)).toEqual([method, { id: "s_1", folder: "home/Studio/site" }]);
    const before = sent.length;
    expect(await go({ id: "s_1" }, undefined)).toEqual({ cancelled: true });
    expect(await go({ id: "s_1", folder: "home/Studio/site" }, join(homedir(), "site"))).toContain("the person picks the folder");
    expect(sent).toHaveLength(before);
    expect(await go({ id: "s_1" }, "/opt/elsewhere")).toContain("pick one inside it");
  });

  test("a new session (spec §9.4): agent.start takes only the part's own pick token for a folder in this environment's home, never a path", async () => {
    const tokens = new PickTokens();
    const sent: unknown[] = [];
    const go = (params: unknown) => {
      const { r } = route({ tree: { windowId: 1, pluginId: THIRD }, caps: ["sessions.start"], method: "agent.start", params, gesture: true, tokens, request: async (m, p) => { sent.push([m, p]); return appConnection(m, p); } });
      return routeCall(r).then((v) => v, (e: Error) => e.message);
    };
    const inHome = tokens.issue(THIRD, join(homedir(), "projects", "moss"), "agent.start");
    expect(await go({ backend: "codex", root: inHome })).toEqual({ session: "s_new" });
    expect(sent.at(-1)).toEqual(["agent.start", { backend: "codex", computer: "Studio", root: "home/Studio/projects/moss" }]);
    const projectRoot = tokens.issue(THIRD, join(homedir(), "projects", "store"), "agent.start");
    expect(await go({ backend: "codex", root: projectRoot, projectName: " Store " })).toEqual({ session: "s_new" });
    expect(sent.at(-1)).toEqual(["agent.start", { backend: "codex", computer: "Studio", root: "home/Studio/projects/store", projectName: "Store" }]);
    // Spent: a second use is refused.
    expect(await go({ backend: "codex", root: inHome })).toBe("pick the session's folder first");
    // A path from the page, another part's token, a token for another use: refused, nothing started.
    sent.length = 0;
    expect(await go({ backend: "codex", root: join(homedir(), "projects") })).toBe("pick the session's folder first");
    expect(await go({ backend: "codex", root: tokens.issue("someone-else", join(homedir(), "x"), "agent.start") })).toBe("pick the session's folder first");
    expect(await go({ backend: "codex", root: tokens.issue(THIRD, join(homedir(), "x"), "plugin.install") })).toBe("pick the session's folder first");
    // A folder outside the home, or the home itself: refused.
    expect(await go({ backend: "codex", root: tokens.issue(THIRD, "/opt/elsewhere", "agent.start") })).toBe("a session works in a folder of this environment's home: pick one inside it");
    expect(await go({ backend: "codex", root: tokens.issue(THIRD, homedir(), "agent.start") })).toBe("a session works in a folder of this environment's home: pick one inside it");
    expect(await go({ backend: "../x", root: tokens.issue(THIRD, join(homedir(), "x"), "agent.start") })).toBe("which agent?");
    expect(sent.filter((x) => (x as string[])[0] === "agent.start")).toEqual([]);
    // Its own capability: neither sessions.read nor user.send ("sends as you") starts a session, or picks its folder.
    expect(treeVerdict(["sessions.read"], "agent.start")).toMatchObject({ ok: false, owned: true });
    expect(treeVerdict(["user.send"], "agent.start")).toMatchObject({ ok: false, owned: true });
    expect(treeVerdict(["user.send"], "ui.pick", { kind: "folder", use: "agent.start" })).toMatchObject({ ok: false, owned: true });
  });

  test("a model or effort an agent doesn't list is refused before it reaches the agent; an agent whose options are unknown gets the shape check only", async () => {
    const tokens = new PickTokens();
    const sent: unknown[][] = [];
    const go = (params: unknown) => {
      const { r } = route({ tree: { windowId: 1, pluginId: THIRD }, caps: ["sessions.start"], method: "agent.start", params, gesture: true, tokens, request: async (m, p) => { sent.push([m, p]); return appConnection(m, p); } });
      return routeCall(r).then((v) => v, (e: Error) => e.message);
    };
    const root = () => tokens.issue(THIRD, join(homedir(), "projects", "moss"), "agent.start");
    const starts = () => sent.filter((x) => x[0] === "agent.start").length;
    expect(await go({ backend: "codex", root: root(), model: "gpt-9" })).toBe("that agent doesn't offer that model");
    expect(await go({ backend: "codex", root: root(), model: "gpt-6", effort: "max" })).toBe("that model doesn't offer that effort");
    expect(await go({ backend: "codex", root: root(), effort: "max" })).toBe("that model doesn't offer that effort");
    expect(starts()).toBe(0);
    expect(await go({ backend: "codex", root: root(), model: "gpt-6", effort: "high" })).toEqual({ session: "s_new" });
    expect(await go({ backend: "codex", root: root(), model: "gpt-6-mini" })).toEqual({ session: "s_new" });
    // Unknown until started: any well-shaped model and effort pass on to the agent, as before.
    expect(await go({ backend: "gemini", root: root(), model: "whatever-1", effort: "turbo" })).toEqual({ session: "s_new" });
    expect(starts()).toBe(3);
  });

  test("reads by kind (spec revision 19, §3.6): conversation.read alone reaches no code session, sessions.read alone no bot's conversation", async () => {
    const kinds: Record<string, string> = { s_code: "coding", agent_task: "agent", b_alpha: "bot", st_alpha: "side-thread" };
    const ask = async (caps: string[], method: string, id: string) => {
      const calls: string[] = [];
      const { r } = route({
        tree: { windowId: 1, pluginId: THIRD }, caps, method, params: { id }, gesture: false,
        request: async (m, p) => { calls.push(m); return m === "session.get" ? (kinds[(p as { id: string }).id] === undefined ? Promise.reject(new Error("no such session")) : { session: { id: (p as { id: string }).id, kind: kinds[(p as { id: string }).id] } }) : "app"; },
      });
      const got = await routeCall(r).then((v) => v, (e: Error) => e.message);
      return { got, calls };
    };
    for (const m of ["session.diff", "session.outputs", "session.context", "session.connectors"]) {
      // A code session (a coding session, or a bot's coding task): sessions.read, never conversation.read.
      for (const id of ["s_code", "agent_task"]) {
        expect(await ask(["sessions.read"], m, id)).toEqual({ got: "app", calls: ["session.get", m] });
        expect(await ask(["conversation.read"], m, id)).toEqual({ got: `${m} on this session needs the sessions.read capability`, calls: ["session.get"] });
      }
      // A bot's conversation and its side threads: conversation.read, never sessions.read.
      for (const id of ["b_alpha", "st_alpha"]) {
        expect(await ask(["conversation.read"], m, id)).toEqual({ got: "app", calls: ["session.get", m] });
        expect(await ask(["sessions.read"], m, id)).toEqual({ got: `${m} on this session needs the conversation.read capability`, calls: ["session.get"] });
      }
      // A session the core doesn't know, or none named: refused, nothing read.
      expect(await ask(["sessions.read", "conversation.read"], m, "s_gone")).toEqual({ got: "no session s_gone", calls: ["session.get"] });
      expect((await ask(["sessions.read"], m, undefined as never)).calls).toEqual([]);
    }
    // The archive (the previous app's sessions, whose kind isn't kept): both reads, neither alone.
    for (const m of ["archive.list", "archive.history"]) {
      expect(treeVerdict(["sessions.read"], m)).toMatchObject({ ok: false, owned: true });
      expect(treeVerdict(["conversation.read"], m)).toMatchObject({ ok: false, owned: true });
      expect(treeVerdict(["sessions.read", "conversation.read"], m)).toMatchObject({ ok: true });
    }
  });

  test("a non-moss layer's calls are unchanged: the layer door still refuses each of them", () => {
    // The table is reached only for the bundled tree's parts; for any other layer, the layer role's methods stand.
    for (const m of ["session.send", "session.setModel", "session.interrupt", "session.stop", "computer.setLevel", "device.revoke", "main.set", "models.list", "account.status", "card.answer", "card.confirm"]) {
      if (m === "card.confirm") continue; // the layer role's own (the sealed card's)
      expect(LAYER_METHODS.has(m)).toBe(false);
    }
  });

  test("every table entry is a named method", () => {
    for (const m of Object.keys(TREE_CALLS)) expect(m).toMatch(/^[a-z]+(\.[A-Za-z]+)+$/);
  });
});

import { PART_LOG_LINES_MAX, PICK_TOKEN_MS, PickTokens, pageParams, routeCall, type KeyTarget, type TreeRoute } from "../src/main/ui/tree-calls";

// The bundled parts this file names (their ids only NAME them here; what each may do is its manifest's capabilities).
const PLUGINS_PART = "moss/plugin-index";
const BOT_EDITOR_PART = "bot-editor";
const CONVERSATION_PART = "moss/conversation";
const CHARACTER_PART = "moss/character";
const SHELL_PART = "moss/shell";

/** A test's route: `tree` names the calling part (its capabilities its manifest's, or `caps` for a third party's). */
type Over = Partial<Omit<TreeRoute, "caller">> & { gesture?: boolean; tree?: { windowId: number; pluginId: string } | undefined; caps?: readonly string[] };
function route(over: Over) {
  const calls: string[] = [];
  const logs: string[] = [];
  const { tree, caps, ...rest } = over;
  const who = "tree" in over ? tree : { windowId: 1, pluginId: "moss/composer" };
  const caller: TreeCaller | undefined = who === undefined ? undefined : { ...who, capabilities: caps !== undefined ? new Set(caps) : capsOf(who.pluginId) };
  const r: TreeRoute = {
    caller,
    method: "session.setModel",
    params: {},
    takeGesture: () => over.gesture ?? false,
    request: async (m) => { calls.push(`app:${m}`); return "app"; },
    layer: async () => { calls.push("layer"); return "layer"; },
    log: (l) => logs.push(l),
    refuse: (why) => new Error(why),
    ...rest,
  };
  return { r, calls, logs };
}

describe("routing a part's call", () => {
  test("a part that isn't the bundled tree's goes the layer door, whatever the method", async () => {
    for (const method of ["session.send", "session.setModel", "ui.set", "models.list", "computer.setLevel"]) {
      const { r, calls } = route({ tree: undefined, method, gesture: true });
      expect(await routeCall(r)).toBe("layer");
      expect(calls).toEqual(["layer"]);
    }
  });

  test("a conversation or composer frame has no settings capability: its settings writes go the layer door (the core's own rules), never the app's connection", async () => {
    for (const part of ["moss/conversation", "moss/composer"]) {
      for (const method of ["ui.set", "plugin.setEnabled", "plugin.settings.set"]) {
        const { r, calls } = route({ tree: { windowId: 1, pluginId: part }, method, params: { patch: { appearance: "dark" } }, gesture: true });
        expect(await routeCall(r)).toBe("layer");
        expect(calls).toEqual(["layer"]);
      }
      // A write the layer role doesn't have is refused, with the capability it needs.
      const { r, calls, logs } = route({ tree: { windowId: 1, pluginId: part }, method: "tool.setPermission", gesture: true });
      await expect(routeCall(r)).rejects.toThrow("tool.setPermission needs the tools.permissions capability");
      expect(calls).toEqual([]);
      expect(logs[0]).toContain("refused");
    }
    const { r, calls } = route({ tree: { windowId: 1, pluginId: "moss/settings" }, method: "ui.set", params: { patch: { appearance: "dark" } }, gesture: true });
    expect(await routeCall(r)).toBe("app");
    expect(calls).toEqual(["app:ui.set"]);
  });

  test("switching a plugin on or off is the settings part's and needs the user's click", async () => {
    const t = { windowId: 1, pluginId: "moss/settings" };
    const none = route({ tree: t, method: "plugin.setEnabled", gesture: false });
    await expect(routeCall(none.r)).rejects.toThrow("only right after the user's own key press or click");
    expect(none.calls).toEqual([]);
    expect(await routeCall(route({ tree: t, method: "plugin.setEnabled", gesture: true }).r)).toBe("app");
    const other = route({ tree: { windowId: 1, pluginId: "moss/composer" }, method: "plugin.setEnabled", gesture: true });
    expect(await routeCall(other.r)).toBe("layer");
    // A third party's part with plugins.manage passes as Settings does, on the user's press.
    const third = { windowId: 1, pluginId: "my-settings" };
    expect(await routeCall(route({ tree: third, caps: ["plugins.manage"], method: "plugin.setEnabled", gesture: true }).r)).toBe("app");
    await expect(routeCall(route({ tree: third, caps: ["plugins.manage"], method: "plugin.setEnabled", gesture: false }).r)).rejects.toThrow("only right after");
  });

  test("a bare session.send, a card answer and a trust-changing call never reach the core from the tree", async () => {
    for (const method of ["session.send", "card.answer", "card.confirm", "computer.setLevel"]) {
      const { r, calls } = route({ method, gesture: true });
      await expect(routeCall(r)).rejects.toThrow();
      expect(calls).toEqual([]);
    }
  });

  test("a method the table doesn't name falls to the layer door, which keeps its own list", async () => {
    const { r, calls } = route({ method: "plugin.restartEverything" });
    expect(await routeCall(r)).toBe("layer");
    expect(calls).toEqual(["layer"]);
  });

  test("a bot's user layer is the bot editor's, with the user's click; no other part's; the retired avatar fields are refused", async () => {
    const patch = { id: "alpha", patch: { instructions: "x" } };
    const editor = { windowId: 1, pluginId: "bot-editor" };
    expect(await routeCall(route({ tree: editor, method: "bot.setUserLayer", params: patch, gesture: true }).r)).toBe("app");
    const none = route({ tree: editor, method: "bot.setUserLayer", params: patch, gesture: false });
    await expect(routeCall(none.r)).rejects.toThrow("only right after");
    expect(none.calls).toEqual([]);
    // Without bots.edit: the layer door, where the core raises its card for a user-layer change.
    // (The composer holds bots.edit for its model picker on a bot's main conversation.)
    for (const part of ["moss/conversation", "moss/settings"]) {
      const other = route({ tree: { windowId: 1, pluginId: part }, method: "bot.setUserLayer", params: patch, gesture: true });
      expect(await routeCall(other.r)).toBe("layer");
      expect(other.calls).toEqual(["layer"]);
    }
    // A third party's bot editor with bots.edit passes.
    expect(await routeCall(route({ tree: { windowId: 1, pluginId: "my-editor" }, caps: ["bots.edit"], method: "bot.setUserLayer", params: patch, gesture: true }).r)).toBe("app");
    // The figure is the avatar plugin's own setting now: a layer patch naming it is refused, alone or mixed, before any press is spent.
    for (const p of [{ avatar: null }, { avatarCredit: "x" }, { avatar: null, theme: null }]) {
      const r = route({ tree: editor, method: "bot.setUserLayer", params: { id: "alpha", patch: p }, gesture: true });
      await expect(routeCall(r.r)).rejects.toThrow("avatar plugin's own setting");
      expect(r.calls).toEqual([]);
    }
  });

  test("another plugin's settings take plugins.read (a read) and plugins.manage (a write, on a press); a part's own go through the plugin API, not this door", async () => {
    // The composer holds neither: a read is refused (not the layer role's), a write goes the layer door.
    const composer = { windowId: 1, pluginId: "moss/composer" };
    const read = route({ tree: composer, method: "plugin.settings.get", params: { id: "moss/provider-gcp" } });
    await expect(routeCall(read.r)).rejects.toThrow("plugin.settings.get needs the plugins.read capability");
    expect(read.calls).toEqual([]);
    expect(await routeCall(route({ tree: composer, method: "plugin.settings.set", params: { id: "moss/provider-gcp", key: "project", value: "x" }, gesture: true }).r)).toBe("layer");
    // A third party with plugins.read reads any plugin's settings view (a secret only as set or not, the core's own).
    const reader = route({ tree: { windowId: 1, pluginId: "my-plugins" }, caps: ["plugins.read"], method: "plugin.settings.get", params: { id: "moss/provider-gcp" } });
    expect(await routeCall(reader.r)).toBe("app");
    expect(reader.calls).toEqual(["app:plugin.settings.get"]);
  });
});

describe("the bot editor's lists: a plugin's hides switched off in one spot; a tab's layout patches are retired (G8)", () => {
  const editor = { windowId: 1, pluginId: "bot-editor" };
  const stored = { picks: [], lists: [{ spot: "status", order: ["a"], hidden: [] }, { spot: "bot.tab", bot: "luna", order: [], hidden: ["old#x"] }, { spot: "bot.tab", bot: "alpha", order: [], hidden: ["m#move"] }] };
  const go = (params: unknown, gesture = true) => {
    const got: [string, unknown][] = [];
    const { r } = route({ tree: editor, method: "ui.set", params, gesture, request: async (m, p) => { got.push([m, p]); return m === "ui.settings" ? stored : "app"; } });
    return { run: routeCall(r), got };
  };
  test("a tab's switched-off layout patches are refused (retired), and the ones stored before stay; a plugin's hides in one spot, with the user's click; nothing else", async () => {
    for (const hidden of [["mover#move"], []]) {
      const retired = go({ patch: { lists: [{ spot: "bot.tab", bot: "luna", order: [], hidden }] } });
      await expect(retired.run).rejects.toThrow("retired with the bot tab");
      expect(retired.got).toEqual([]);
    }
    for (const patch of [
      { appearance: "dark" },
      { lists: [{ spot: "status", order: [], hidden: ["x"] }] },
      { lists: [{ spot: "bot.tab", order: [], hidden: [] }] },
      { lists: [{ spot: "bot.tab", bot: "luna", order: ["x"], hidden: [] }] },
      { lists: [{ spot: "bot.tab", bot: "luna", order: [], hidden: [], shown: ["x"] }] },
      { lists: [{ spot: "bot.tab", bot: "luna", order: [], hidden: ["Not A Ref"] }] },
      { lists: [{ spot: "bot.tab", bot: "luna", order: [], hidden: [] }, { spot: "bot.tab", bot: "alpha", order: [], hidden: [] }] },
      { lists: [{ spot: "bot.tab", bot: "luna", order: [], hidden: [] }], language: "de" },
    ]) {
      // Refused, or (a look's shape, which takes app.settings the editor lacks) the layer door: never the app's connection.
      const bad = go({ patch });
      expect(["refused", "layer"]).toContain(String(await bad.run.then((v) => v, () => "refused")));
      expect(bad.got).toEqual([]);
    }
    // A plugin's hide switched off in one spot: only that list's `shown`, the user's order and hidden kept.
    const back = go({ patch: { lists: [{ spot: "status", bot: "luna", order: [], hidden: [], shown: ["tidy#no-roll"] }] } });
    await back.run;
    expect(back.got.at(-1)).toEqual(["ui.set", { patch: { lists: [stored.lists[0], stored.lists[1], stored.lists[2], { spot: "status", bot: "luna", order: [], hidden: [], shown: ["tidy#no-roll"] }] } }]);
    const alphaStatus = { picks: [], lists: [{ spot: "status", bot: "alpha", order: ["a"], hidden: ["b"], shown: ["c#d"] }] };
    const keep: [string, unknown][] = [];
    const k = route({ tree: editor, method: "ui.set", params: { patch: { lists: [{ spot: "status", bot: "alpha", order: [], hidden: [], shown: [] }] } }, gesture: true, request: async (m, p) => { keep.push([m, p]); return m === "ui.settings" ? alphaStatus : "app"; } });
    await routeCall(k.r);
    expect(keep.at(-1)).toEqual(["ui.set", { patch: { lists: [{ spot: "status", bot: "alpha", order: ["a"], hidden: ["b"] }] } }]);
    for (const l of [{ spot: "status", bot: "luna", order: ["x"], shown: [] }, { spot: "status", bot: "luna", hidden: ["x"], shown: [] }, { spot: "Not A Spot", bot: "luna", shown: [] }, { spot: "status", bot: "luna", shown: ["Bad Ref"] }]) {
      const bad = go({ patch: { lists: [l] } });
      await expect(bad.run).rejects.toThrow();
      expect(bad.got).toEqual([]);
    }
    const none = go({ patch: { lists: [{ spot: "status", bot: "luna", order: [], hidden: [], shown: ["tidy#no-roll"] }] } }, false);
    await expect(none.run).rejects.toThrow("only right after the user's own");
    expect(verdict("moss/conversation", "ui.set", { patch: { lists: [] } })).toMatchObject({ ok: false, owned: false, why: "ui.set needs the bots.edit capability" });
    expect(treeVerdict(["bots.edit"], "ui.set", { patch: { lists: [] } })).toMatchObject({ ok: true, by: "bots.edit" });
    // bots.edit sets lists, never the look.
    expect(treeVerdict(["bots.edit"], "ui.set", { patch: { appearance: "dark" } })).toMatchObject({ ok: false, why: "ui.set needs the app.settings capability" });
  });
});

describe("the re-founded Voice makes no call through this door (F1): its own settings are the plugin API's", () => {
  test("voice.stop, voice.speak and voice.played are gone from the door, and its speak-replies switch is its own setting", () => {
    for (const m of ["voice.stop", "voice.speak", "voice.played"]) expect(Object.hasOwn(TREE_CALLS, m)).toBe(false);
    // A patch of `voice` is no shape of ui.set's own: it is the look's, which takes app.settings, and drops what isn't a look key.
    expect(verdict("moss/voice", "ui.set", { patch: { voice: { speakReplies: true } } })).toMatchObject({ ok: false, owned: false, why: "ui.set needs the app.settings capability" });
    expect(verdict("moss/voice", "plugin.settings.get", { id: "moss/voice" })).toMatchObject({ ok: false, owned: true });
  });
});

describe("the Settings page's ui.set", () => {
  const settings = { windowId: 1, pluginId: "moss/settings" };
  const sent = async (params: unknown, gesture = true) => {
    const got: unknown[] = [];
    const { r } = route({ tree: settings, method: "ui.set", params, gesture, request: async (_m, p) => { got.push(p); return "app"; } });
    return { run: routeCall(r), got };
  };
  test("only the user's own click or key press, one call per gesture", async () => {
    let taken = 0;
    const { r } = route({ tree: settings, method: "ui.set", params: { patch: { appearance: "dark" } }, takeGesture: () => taken++ === 0 });
    expect(await routeCall(r)).toBe("app");
    await expect(routeCall(r)).rejects.toThrow("only right after the user's own");
    const none = await sent({ patch: { appearance: "dark" } }, false);
    await expect(none.run).rejects.toThrow("only right after the user's own");
    expect(none.got).toEqual([]);
  });
  test("the keys its controls write pass with their values checked", async () => {
    for (const patch of [{ appearance: "light" }, { appearance: "system" }, { globalTheme: "midnight#night" }, { globalTheme: "moss/base-theme#base" }, { language: "pt-BR" }, { language: "de" }]) {
      const c = await sent({ patch });
      await c.run;
      expect(c.got).toEqual([{ patch }]);
    }
  });
  test("a key no Settings control writes is dropped, and a call with nothing left is refused", async () => {
    const c = await sent({ patch: { appearance: "dark", overrides: { css: "@import url(//x)" }, picks: [], lists: [], textSize: "large", packs: {}, baseTheme: "x#y" }, other: 1 });
    await c.run;
    expect(c.got).toEqual([{ patch: { appearance: "dark" } }]);
    const none = await sent({ patch: { overrides: { css: "a{}" } } });
    await expect(none.run).rejects.toThrow("nothing here is a choice");
    expect(none.got).toEqual([]);
  });
  test("a bad value is refused whole", async () => {
    for (const patch of [{ appearance: "Dark" }, { appearance: 1 }, { globalTheme: "no-hash" }, { globalTheme: "../x#y" }, { language: "en_US" }, { language: "x".repeat(40) }, { language: { a: 1 } }]) {
      const c = await sent({ patch: { language: "de", ...patch } });
      await expect(c.run).rejects.toThrow("isn't a value");
      expect(c.got).toEqual([]);
    }
    for (const bad of [undefined, null, [], { patch: null }, { patch: [] }, { patch: "x" }]) {
      const c = await sent(bad);
      await expect(c.run).rejects.toThrow("what should change");
    }
  });
});

// ---- the Plugins page (class 3, the controller's ruling of 2026-11-11) ----

/** What each table entry needs (F2): the capabilities of which any one lets a part through (none: no capability; the
 *  call holds its own rule), and whether it needs the user's press. Shape-dependent entries are listed with the shape
 *  `paramsFor` sends; their other shapes are tested on their own. */
const EXPECTED: Record<string, { needs: string[]; /** Every one of these as well (`needsAll`). */ all?: string[]; gesture: boolean }> = {
  "ui.settings": { needs: ["app.settings", "bots.edit"], gesture: false },
  "session.diff": { needs: ["sessions.read", "conversation.read"], gesture: false },
  "session.outputs": { needs: ["sessions.read", "conversation.read"], gesture: false },
  "session.context": { needs: ["sessions.read", "conversation.read"], gesture: false },
  "session.nextMessages": { needs: ["sessions.work"], gesture: false },
  "session.labels": { needs: ["sessions.work"], gesture: false },
  "plugin.shown": { needs: ["sessions.work"], gesture: false },
  "session.pins": { needs: ["sessions.read", "conversation.read"], gesture: false },
  "session.connectors": { needs: ["sessions.read", "conversation.read"], gesture: false },
  "session.offers": { needs: ["sessions.read", "conversation.read"], gesture: false },
  "ui.set": { needs: ["app.settings"], gesture: true },
  "ui.secret": { needs: ["plugins.manage", "bots.edit"], gesture: true },
  "plugin.settings.get": { needs: ["plugins.read"], gesture: false },
  "plugin.settings.set": { needs: ["plugins.manage"], gesture: true },
  "bot.setUserLayer": { needs: ["bots.edit"], gesture: true },
  "session.resend": { needs: ["user.send"], gesture: true },
  "conversation.messageAction": { needs: [], gesture: true },
  "ui.pick": { needs: ["plugins.manage"], gesture: true },
  "account.status": { needs: ["account.read"], gesture: false },
  ...Object.fromEntries(DEVICE_CALLS.map((m) => [m, { needs: ["devices.manage"], gesture: true }])),
  "device.relay.get": { needs: ["devices.relay"], gesture: false },
  "device.relay.set": { needs: ["devices.relay"], gesture: true },
  // The deletion lane: each a press that asks; the engine's sealed card decides.
  "session.delete": { needs: ["sessions.delete"], gesture: true },
  ...Object.fromEntries(["session.changes", "session.diffLines", "session.turnChanges", "session.branches", "session.tasks", "session.taskSteps", "session.taskOutput", "session.servers", "session.points", "session.pointLook"].map((m) => [m, { needs: ["sessions.read", "conversation.read"], gesture: false }])),
  ...Object.fromEntries(["session.switchBranch", "session.createPr", "session.unlinkPr", "session.connectorSignIn", "session.stopTask", "session.clearTasks", "session.compact", "session.takeBack", "session.sendWaiting", "session.startOver", "session.addFolder", "session.changeFolder", "session.removeFolder", "session.goBack", "session.setStyle", "session.setManyAgents", "session.setCompactAt", "session.outputOpen", "session.replyFileOpen", "session.folderOpen", "session.organize", "session.closePrivate", "session.pin", "session.putAway", "session.keepAwake", "session.setPlugin"].map((m) => [m, { needs: ["sessions.work"], gesture: true }])),
  "session.markSeen": { needs: ["sessions.read"], gesture: true },
  "talk.list": { needs: ["sessions.read"], gesture: false },
  "talk.end": { needs: ["sessions.work"], gesture: true },
  "talk.allow": { needs: ["user.send"], gesture: true },
  "library.list": { needs: ["sessions.read"], gesture: false },
  "library.own": { needs: ["sessions.read"], gesture: false },
  "library.place": { needs: ["sessions.work"], all: ["files"], gesture: false },
  ...Object.fromEntries(["library.preview", "library.read"].map((m) => [m, { needs: ["sessions.read"], all: ["files"], gesture: false }])),
  "library.open": { needs: ["sessions.work"], gesture: true },
  "library.space": { needs: ["sessions.read", "devices.read"], gesture: false },
  "library.remove": { needs: ["sessions.work"], gesture: true },
  "session.programs": { needs: ["sessions.work"], gesture: false },
  "session.read": { needs: ["sessions.read"], gesture: false },
  "account.delete": { needs: ["data.delete"], gesture: true },
  "account.signIn": { needs: ["data.delete"], gesture: true },
  "account.signOut": { needs: ["data.delete"], gesture: true },
  "home.erase": { needs: ["data.delete"], gesture: true },
  "bot.delete": { needs: ["bots.edit"], gesture: true },
  "archive.history": { needs: [], all: ["sessions.read", "conversation.read"], gesture: false },
  "archive.list": { needs: [], all: ["sessions.read", "conversation.read"], gesture: false },
  "models.list": { needs: ["sessions.read", "bots.read"], gesture: false },
  "plugin.logs": { needs: ["logs.read"], gesture: false },
  "tool.permissions": { needs: ["tools.permissions"], gesture: false },
  "tool.setPermission": { needs: ["tools.permissions"], gesture: true },
  "tool.setAvailability": { needs: ["tools.permissions"], gesture: true },
  "tool.takeBackRule": { needs: ["tools.permissions"], gesture: true },
  "point.active.list": { needs: ["app.settings"], gesture: false },
  "point.active.set": { needs: ["app.settings"], gesture: true },
  "computer.list": { needs: ["computers.read"], gesture: false },
  "app.news": { needs: ["shell.control"], gesture: false },
  "app.openNews": { needs: ["shell.control"], gesture: true },
  "app.update": { needs: ["shell.control"], gesture: false },
  "app.installUpdate": { needs: ["shell.control"], gesture: true },
  "screen.remote.displays": { needs: ["screen.remote"], gesture: false },
  "screen.remote.watch": { needs: ["screen.remote"], gesture: true },
  "screen.remote.stop": { needs: ["screen.remote"], gesture: false },
  "screen.works": { needs: ["screen.remote"], gesture: false },
  "screen.work": { needs: ["screen.remote"], gesture: false },
  "screen.take": { needs: ["screen.remote"], gesture: false },
  "screen.giveBack": { needs: ["screen.remote"], gesture: false },
  "screen.permissions": { needs: ["app.settings"], gesture: false },
  "screen.ask": { needs: ["app.settings"], gesture: true },
  "settings.list": { needs: ["app.settings"], gesture: false },
  "settings.choices": { needs: ["app.settings"], gesture: false },
  "settings.icon": { needs: ["app.settings"], gesture: false },
  "settings.set": { needs: ["app.settings"], gesture: true },
  "settings.openFile": { needs: ["app.settings"], gesture: true },
  "reads.list": { needs: ["app.settings"], gesture: false },
  "reads.deny": { needs: ["app.settings"], gesture: true },
  "reads.remove": { needs: ["app.settings"], gesture: true },
  "coding.list": { needs: ["app.settings"], gesture: false },
  "coding.get": { needs: ["app.settings"], gesture: false },
  "coding.set": { needs: ["app.settings"], gesture: true },
  "others.look": { needs: ["app.settings"], gesture: true },
  "others.take": { needs: ["app.settings"], gesture: true },
  "device.rename": { needs: ["devices.manage"], gesture: true },
  "cli.path.get": { needs: ["app.settings"], gesture: false },
  "release.status": { needs: ["app.settings"], gesture: false },
  "cli.path.set": { needs: ["app.settings"], gesture: true },
  "agent.backends": { needs: ["sessions.read"], gesture: false },
  "agent.start": { needs: ["sessions.start"], gesture: true },
  "agent.listOutside": { needs: ["sessions.start"], all: ["sessions.read"], gesture: true },
  "agent.adoptOutside": { needs: ["sessions.start"], all: ["sessions.read"], gesture: true },
  "agent.finishProject": { needs: ["sessions.start"], all: ["sessions.read"], gesture: true },
  "agent.folders": { needs: ["sessions.start"], gesture: false },
  "projects.list": { needs: ["sessions.read"], gesture: false },
  "projects.get": { needs: ["sessions.read"], gesture: false },
  "projects.openSession": { needs: ["sessions.read"], gesture: false },
  "projects.create": { needs: ["sessions.start"], all: ["sessions.read"], gesture: true },
  "projects.edit": { needs: ["sessions.start"], all: ["sessions.read"], gesture: true },
  "projects.tell": { needs: ["sessions.start"], all: ["sessions.read"], gesture: true },
  "projects.moveSession": { needs: ["sessions.start"], all: ["sessions.read"], gesture: true },
  "coderoutines.list": { needs: ["sessions.read"], gesture: false },
  "coderoutines.get": { needs: ["sessions.read"], gesture: false },
  "coderoutines.openRun": { needs: ["sessions.read"], gesture: false },
  "coderoutines.create": { needs: ["sessions.start"], all: ["sessions.read"], gesture: true },
  "coderoutines.edit": { needs: ["sessions.start"], all: ["sessions.read"], gesture: true },
  "coderoutines.delete": { needs: ["sessions.start"], all: ["sessions.read"], gesture: true },
  "coderoutines.runNow": { needs: ["sessions.start"], all: ["sessions.read"], gesture: true },
  "coderoutines.stop": { needs: ["sessions.start"], all: ["sessions.read"], gesture: true },
  "session.export": { needs: ["sessions.read"], gesture: true },
  "session.move": { needs: ["sessions.work"], gesture: true },
  "session.moveStatus": { needs: ["sessions.read"], gesture: false },
  "session.search": { needs: ["sessions.read"], gesture: false },
  "session.moveGo": { needs: ["sessions.work"], gesture: true },
  "session.moveStop": { needs: ["sessions.work"], gesture: true },
  "session.moveCopy": { needs: ["sessions.work"], gesture: true },
  "session.sideChat": { needs: ["sessions.work"], gesture: true },
  "session.branch": { needs: ["sessions.work"], gesture: true },
  "session.skipQuestion": { needs: ["sessions.work"], gesture: true },
  "session.answerPlan": { needs: ["sessions.work"], gesture: true },
  "session.planThen": { needs: ["sessions.work"], gesture: true },
  "session.answerProposal": { needs: ["sessions.work"], gesture: true },
  "terminal.runLine": { needs: ["sessions.work"], gesture: true },
  "agent.repositories": { needs: ["sessions.start"], gesture: false },
  "agent.clone": { needs: ["sessions.start"], gesture: true },
  "agent.cloneStatus": { needs: ["sessions.start"], gesture: false },
  "agent.cloneStop": { needs: ["sessions.start"], gesture: true },
  "app.openIn": { needs: ["shell.control"], gesture: true },
  "app.openSetup": { needs: ["app.settings"], gesture: true },
  "agent.options": { needs: ["sessions.start"], gesture: false },
  "agent.recent": { needs: ["sessions.start"], gesture: false },
  ...Object.fromEntries(["plugin.list", "plugin.get", "plugin.ui", "plugin.index.list", "plugin.index.search", "plugin.connector.list", "plugin.auth.list", "plugin.dev.list", "plugin.grant.list", "command.list", "notify.mutes"].map((m) => [m, { needs: ["plugins.read"], gesture: false }])),
  ...Object.fromEntries(["plugin.install", "plugin.remove", "plugin.update", "plugin.pin", "plugin.restart", "plugin.index.add", "plugin.index.remove", "plugin.auth.signIn", "plugin.auth.signOut", "plugin.dev.add", "plugin.dev.remove", "plugin.grant.remove", "plugin.setScope", "plugin.setPlace", "plugin.setComputers", "plugin.confirmAdult", "plugin.dev.renew", "notify.setMuted", "plugin.setEnabled"].map((m) => [m, { needs: ["plugins.manage"], gesture: true }])),
};
/** One active message action, as the part's own spot resolves it. */
const PIN_ENTRY = [{ ref: "alpha#pin", pluginId: "alpha", fields: { title: "Pin", call: "pinReply" } }];
/** A third party's part: its id names nothing the door knows. */
const THIRD = "acme-panel";

/** The app's connection as the door's own look-ups see it: a plugin with one plain setting (`k`, `region`) and one key
 *  (`token`), and one `api-key` sign-in (index 0) and one browser sign-in (index 1). */
async function appConnection(method: string, params?: unknown): Promise<unknown> {
  if (method === "computer.list") return { computers: [{ name: "Studio", link: "self" }, { name: "Laptop", link: "lan" }] };
  if (method === "agent.start") return { session: "s_new" };
  if (method === "agent.options") {
    const b = (params as { backend?: string } | undefined)?.backend;
    if (b === "codex") return { backend: b, known: true, source: "catalog", models: [{ id: "gpt-6", name: "GPT-6", efforts: ["low", "high"] }, { id: "gpt-6-mini", name: "Mini", efforts: [] }], default: { model: "gpt-6" } };
    return { backend: b, known: false, source: "unknown", models: [] };
  }
  if (method === "agent.recent") return { backend: "codex", model: "gpt-6", effort: "high", computer: "Studio", roots: [{ root: "home/Studio/projects/recent-a", at: 3 }, { root: "home/Studio/projects/gone-b", at: 2 }, { root: "home/Laptop/projects/other", at: 1 }, { root: "home/Studio/../../etc", at: 1 }] };
  // The core's own session, for a read by kind: a bot's conversation (`b_…`), else a code session.
  if (method === "session.get") return { session: { kind: String((params as { id?: unknown } | undefined)?.id ?? "").startsWith("b_") ? "bot" : "coding", backend: "moss-code", root: "home/Studio/code/app", computer: "Studio" } };
  if (method === "plugin.get") return { plugin: { id: "tarot", manifest: { settings: { k: { type: "string" }, region: { type: "string" }, token: { type: "secret" } } } } };
  if (method === "bot.list") return { bots: [{ id: "alpha" }, { id: "tarot-panel" }] };
  if (method === "session.resend") return { seq: 9 };
  if (method === "account.signIn") return { url: "https://accounts.example.test/start" };
  if (method === "plugin.auth.list") return { auth: [{ index: 0, method: "api-key", state: "signed-out" }, { index: 1, method: "oauth-pkce", state: "signed-out" }] };
  return "app";
}

/** Each live entry's WORST single call from a part, classified (the reviewer's table): a sealed card the core raises, a
 *  dialog main owns, a read, or a harmless change. The test below fails on an entry with none. */
type Worst = "sealed card" | "main-owned dialog" | "read" | "harmless change" | "starts a model turn" | "user's permission press";
const WORST: Record<string, Worst> = {
  "ui.settings": "read", // the app's settings as the parts show them
  "session.diff": "read", // a session's changes in its folder: git read only (no optional locks, no fsmonitor, no external diff or textconv), bounded
  "session.outputs": "read", // the names of the files in a session's outputs folder
  "talk.list": "read", // whether the person speaks with a session aloud, with which, and since when
  "talk.allow": "harmless change", // the switch for talks: on, one still opens by the person's own press alone, and the app shows it
  "talk.end": "harmless change", // that talk is over: nothing listens or speaks any more
  "library.list": "read", // names, sizes and times of what the coding sessions made
  "library.own": "read", // the folder the person's own library files lie in
  "library.place": "harmless change", // makes that folder and gives a new file a free name in it; nothing is written
  "library.preview": "read", // a small picture or the first lines of one of them
  "library.read": "read", // one of them, to show beside the list
  "library.space": "read", // how much space the kept files take, and how many are still being copied
  "library.remove": "user's permission press", // deletes files the library keeps: the originals stay
  "library.open": "user's permission press", // opens one of them in its usual app, as a double-click would; the engine checks the read rules again
  "session.context": "read", // a session's last measured prompt size against its model's window
  "session.pins": "read", // a session's pinned answers, each with its first line
  "session.nextMessages": "read", // up to three short lines the light model wrote after an answer; nothing is sent or changed
  "session.labels": "read", // a few words the light model wrote for a command or an agent's task; nothing is sent or changed
  "plugin.shown": "read", // which plugins' panels the window shows: the order of those still coming up, nothing started
  "session.connectors": "read", // counts of the plugin MCP servers a session gets and of those waiting for a sign-in
  "session.offers": "read", // the names of an agent's commands, and the person's own messages still waiting in that conversation
  "session.compact": "starts a model turn", // the conversation becomes a summary, as it does by itself when it is full
  "session.startOver": "harmless change", // a new coding session where this one works, with no prompt: as agent.start, in a folder the person already chose
  "session.addFolder": "harmless change", // another folder for a session of the person's, picked in main's own dialog; what may change in it goes by the session's level, as before
  "session.changeFolder": "harmless change", // the folder a session of the person's goes on in, picked in main's own dialog; what may change in it goes by the session's level, as before
  "session.removeFolder": "harmless change", // that folder taken back from the session; the folder itself stays as it is
  "session.points": "read", // the first lines of the person's own messages in that session, and when they were
  "session.pointLook": "read", // the names of files in the session's folder, and how many of their lines differ
  "session.goBack": "harmless change", // files of the session's folder as they were before a message; how they are now is kept first, so it can be taken back
  "session.setManyAgents": "harmless change", // its agents work at the session's own level
  "session.setCompactAt": "harmless change", // when a session's agent summarizes its own conversation
  "session.setStyle": "harmless change", // which of the answer styles there are a session's agent follows
  "session.takeBack": "harmless change", // a message of the person's that never ran: its words come back to them
  "session.sendWaiting": "starts a model turn", // the person's own waiting message, a turn earlier
  "session.changes": "read", // counts of what a session changed, its repository's name and its pull requests
  "session.diffLines": "read", // unchanged lines of a file the diff lists, never another file's
  "session.turnChanges": "read", // the lines the session's own edits changed, never of a file its read rules keep closed
  "session.branches": "read", // the branch names of a session's repository
  "session.tasks": "read", // what runs beside a session: names, times and states
  "session.taskSteps": "read", // the titles of one task's tool calls and how each ended
  "session.taskOutput": "read", // what one background command printed
  "session.servers": "read", // which web servers the session has, by address and program
  "session.switchBranch": "user's permission press", // git's own switch in the session's folder, which loses nothing: refused where it can't carry the changes, and while an agent works there
  "session.connectorSignIn": "user's permission press", // starts a connector's sign-in in the person's own browser: their own press on Sign in; the part never sees the address
  "session.createPr": "user's permission press", // pushes the session's branch and makes its pull request with the person's GitHub sign-in: their own press on Create PR
  "session.stopTask": "harmless change", // stops a background command or an agent the session started; the session goes on
  "session.unlinkPr": "harmless change", // takes a pull request out of the session's list; the pull request stays as it is
  "session.clearTasks": "harmless change", // takes finished tasks out of a list; nothing is deleted
  "session.outputOpen": "user's permission press", // opens a file the session delivered in its usual app, as a double-click would: their own press on its name
  "session.replyFileOpen": "user's permission press", // opens a file a reply listed in its usual app, as a double-click would; the engine checks the entry and the read rules again
  "session.folderOpen": "user's permission press", // shows the session's own folder in this computer's file manager, as opening it by hand would
  "session.programs": "read", // the names of the editors and terminals installed on this environment
  "session.pin": "harmless change", // an answer pinned in the person's own overview, or taken off
  "session.putAway": "harmless change", // takes away the card an agent left as its turn ended; nothing is sent
  "session.organize": "harmless change", // a session's name and place in the person's list; it goes on as it was, and archiving is taken back the same way
  "session.closePrivate": "user's permission press", // deletes a private chat, which is known to its window alone; the engine refuses any other session
  "session.read": "harmless change", // takes the unread mark off the session the person has open
  "session.keepAwake": "harmless change", // the environment doesn't sleep while the session isn't archived; the same press takes it back
  "session.setPlugin": "harmless change", // a plugin's tools off for one session, or back to what they are everywhere
  "session.markSeen": "harmless change", // the person's own place in the list of changed files
  "ui.set": "harmless change", // appearance and notification choices, the settings part's own, nothing that runs code
  "plugin.settings.get": "read", // a key's value never: only whether one is set
  "plugin.settings.set": "sealed card", // a setting a host, env, args, hook or backend takes from cards; a key is refused (noSecret, and main looks the kind up); the rest are plain
  "conversation.messageAction": "harmless change", // runs one handler of the entry's own plugin's `ui` table, as that plugin (what its own component could call), with the session and the message's seq only
  "session.resend": "starts a model turn", // like the composer's own send: the daemon sends the user's own message that began the latest failed turn again, as a new message from the app, when it checks every condition; a model runs on it
  "bot.setUserLayer": "harmless change", // the user's own words for a bot, from the bot editor, on their click; no capability moves
  "account.status": "read",
  "archive.history": "read",
  "archive.list": "read",
  "plugin.list": "read",
  "plugin.get": "read",
  "plugin.ui": "read",
  "plugin.index.list": "read",
  "plugin.index.search": "read",
  "plugin.connector.list": "read",
  "models.list": "read",
  "plugin.setEnabled": "sealed card", // turning a found plugin on raises its OK card; turning an OK'd plugin back on (or off) is a gesture (accepted)
  "plugin.logs": "read", // its own file only, key-looking runs cut to "…"
  "tool.permissions": "read", // plugin tools by their own names, each with its value and the bots' saved card rules
  "device.pair.begin": "harmless change", // shows a code for another device to enter; nothing is added by it
  "device.pair.join": "user's permission press", // dials out to the device a typed code names and starts a pairing with it; the person's own press, and nothing is added until the add card (which shows the four words itself)
  "device.relay.get": "read", // n0's relays, none, or the address of the person's own server
  "device.relay.set": "user's permission press", // which relay the links use: a relay sees which devices are online, never what they say; the person's own press, https only, applied at once
  "device.pair.cancel": "harmless change", // ends a pairing under way
  "device.revoke": "sealed card", // removing a device: the engine raises the sealed card, and `applied: false` comes back until the user answers it
  "device.leave": "sealed card", // this environment leaving the person's devices: the engine's card, as a removal
  "device.addBack": "sealed card", // a device this environment alone had removed comes back: the engine's card
  "main.set": "sealed card", // making a computer the main one: that computer's engine raises its sealed card, and `applied: false` comes back until the user answers it
  // The deletion lane: each ask raises the engine's sealed card (naming what goes and what stays); `applied: false` comes back until the user answers it.
  "session.delete": "sealed card",
  "account.delete": "sealed card",
  "account.signIn": "main-owned dialog", // the engine's own sign-in page, opened by main in the person's browser (https only); the part is told only that it opened
  "account.signOut": "harmless change", // this computer signs out of the account; the person's own press
  "home.erase": "sealed card",
  "bot.delete": "sealed card",
  "tool.setPermission": "user's permission press", // always allow, ask or always block: the user's own press in Settings, never another part
  "tool.setAvailability": "user's permission press", // off, on demand or always on: what a model is offered, the user's own press in Settings
  "tool.takeBackRule": "user's permission press", // takes back a card's Always allow for one bot
  "point.active.list": "read", // the one-at-a-time points, their fillers and the one active, for Settings' pickers
  "point.active.set": "user's permission press", // which filler of a one-at-a-time point is used: the user's own press in Settings
  "plugin.auth.list": "read",
  "plugin.dev.list": "read",
  "plugin.grant.list": "read", // the files and folders picked for one plugin: paths only the user chose
  "command.list": "read", // each command's default key and whether it is bound, for the Plugins page's Keys lines
  "app.news": "read", // whether the last update has something to show: yes or no
  "app.update": "read", // whether an update of the app is downloaded and what it waits for: counts, no name and no version
  "app.installUpdate": "user's permission press", // installs the app's own checked update and opens it again: the person's own press, MOSS Code's own parts only
  "app.openNews": "harmless change", // that release's page, the app's own address, in the person's browser
  "computer.list": "read", // the computers' names, to tick which a plugin's server runs on
  "screen.remote.displays": "read", // the displays of one of the person's own computers: sizes and which is the main one
  "screen.remote.watch": "user's permission press", // starts a view of another of the person's own computers' screens (the watched computer's own consent is unchanged); the person's own press on Watch
  "screen.remote.stop": "read", // ends one's own view session; nothing is opened
  "screen.works": "read", // who uses a computer now, without the pictures
  "screen.work": "read", // the newest picture a bot or a session took itself; MOSS's own parts' alone
  "screen.take": "harmless change", // the agent waits while the person has that screen: only through a watch, which only their press began; it ends with the watch
  "screen.giveBack": "harmless change", // the agent goes on
  "screen.permissions": "read", // what macOS has granted MOSS Screen: two booleans; never raises a macOS prompt
  "screen.ask": "user's permission press", // asks macOS for the two grants (its own prompts): the person's own press on Allow… in Settings
  "settings.list": "read", // every environment's settings entries; a key only as set
  "settings.choices": "read", // a long choice list (the models) of one environment
  "settings.icon": "read", // an app's icon on its row, a small picture
  "settings.openFile": "user's permission press", // the person's own settings file, in the editor that opens it by hand
  "settings.set": "user's permission press", // one entry of the one settings list, the person's own press in Settings; the engine holds it to the entry's rule, and a raise to Fully automatic needs the page's confirmation (confirmed)
  "reads.list": "read", // the files bots and coding sessions may not read, as the person wrote them
  "coding.list": "read", // the projects of the coding sessions, their instruction files and the names of the notes
  "coding.get": "read", // one of those texts
  "coding.set": "harmless change", // the same text as the person typed it, in the one file it came from; the settings part's alone
  "others.look": "harmless change", // changes nothing; pressed for, since it reads files of other programs: what other coding agents have set up here, without any key; the settings part's alone, and only inside a press
  "others.take": "sealed card", // what the person ticked: a connector and a skill each wait on a card of their own; the settings part's alone
  "reads.deny": "harmless change", // one more place kept from them
  "reads.remove": "user's permission press", // one place they may read again, the person's own press in Settings; the settings part's alone
  "device.rename": "harmless change", // a device's name: no grant hangs on it
  "release.status": "read", // which MOSS this is: its release, build time and commit
  "cli.path.get": "read", // whether `moss` is on a new terminal's PATH: reads a few files (Windows: the user's Path)
  "cli.path.set": "user's permission press", // adds or removes MOSS's one line in the person's shell startup file (Windows: their Path): the person's own press in Settings
  "agent.backends": "read", // the coding agents plugins bring and which computers have them
  "agent.listOutside": "user's permission press",
  "agent.folders": "read", // folder names of one of the person's environments, as tokens; MOSS's own parts only
  "agent.repositories": "read", // the names of their GitHub repositories
  "session.move": "starts a model turn", // its agent gets ready in a turn of its own; nothing is copied before moveGo
  "session.moveStatus": "read",
  "session.search": "read", // a line of each coding session whose messages hold the words, never a bot's conversation
  "session.moveGo": "user's permission press", // copies its folder and what the person ticked to another of their environments; the old folder stays
  "session.moveStop": "harmless change",
  "session.moveCopy": "harmless change",
  "session.sideChat": "harmless change",
  "session.branch": "harmless change",
  "session.answerProposal": "starts a model turn", // the session an agent proposed, on the press of the card that has its whole task
  "terminal.runLine": "user's permission press", // one line of an agent's reply, as the block shows it; the engine looks the line up in the reply itself
  "session.skipQuestion": "harmless change", // the agent that waits is told to go on without an answer
  "session.answerPlan": "harmless change", // the session goes on at the level it had before it planned
  "session.planThen": "harmless change", // which level that is; fully automatic asks in main's own dialog
  "session.export": "main-owned dialog", // main's own save dialog says where; the file holds what a reader of the session sees
  "agent.clone": "harmless change", // a new folder in the person's MOSS folder; never over one that is there
  "agent.cloneStatus": "read",
  "agent.cloneStop": "harmless change",
  "agent.adoptOutside": "user's permission press",
  "agent.finishProject": "user's permission press", // ends idle coordination, keeping every session
  "projects.list": "read", // the person's projects; MOSS's own parts only, as each of these
  "projects.get": "read",
  "projects.openSession": "read", // a copy here of a session another of the person's environments keeps
  "projects.create": "starts a model turn", // as agent.start, with what the person says about the project
  "projects.tell": "starts a model turn", // the person's own words to their sessions, right after their press
  "projects.moveSession": "harmless change", // which project a session of theirs is in
  "projects.edit": "harmless change", // what the person says about a project
  "coderoutines.list": "read", // the person's coding routines; MOSS's own parts only, as each of these
  "coderoutines.get": "read",
  "coderoutines.openRun": "read", // a copy here of a run's session another of the person's environments keeps
  "coderoutines.create": "starts a model turn", // at its times, as agent.start would, in a folder the person picked
  "coderoutines.edit": "starts a model turn",
  "coderoutines.delete": "harmless change", // the routine only: the sessions of its runs stay
  "coderoutines.runNow": "starts a model turn",
  "coderoutines.stop": "harmless change", // ends the run going on; its session stays, as with a stopped task
  "agent.start": "starts a model turn", // a coding session in a folder the person picked in main's dialog; a first message too with user.send
  "app.openSetup": "main-owned dialog", // the app's own setup guide page; the part is told only that it opened
  "app.openIn": "harmless change", // opens a bot's conversation or the window in MOSS (the other program), starting it if needed; the place is data, the person's own press
  "agent.options": "read", // an agent's models and efforts, before any session
  "agent.recent": "read", // the last agent, model and effort; no folder (those are tokens from ui.pick)
  "notify.mutes": "read", // which plugins' notifications are muted
  "notify.setMuted": "harmless change", // mutes or unmutes one plugin's notifications to the user; nothing it may do moves
  "ui.pick": "main-owned dialog", // main's own open dialog; the page gets a one-use token and a name
  "ui.secret": "main-owned dialog", // the app's own key dialog; the key never passes the page
  "plugin.install": "sealed card", // every install raises the core's OK card before anything runs
  "plugin.remove": "sealed card", // main sets card: the removal card
  "plugin.update": "sealed card", // main sets card: an update asks (the yes applies that tree only); a new trigger shows its OK card instead
  "plugin.pin": "harmless change", // at worst holds a plugin's fixes back on this computer (it isn't offered updates); unpinning only returns it to the normal update flow
  "plugin.restart": "harmless change", // restarts the plugin's own processes on the code already OK'd
  "plugin.index.add": "harmless change", // runs nothing: each plugin installed from it asks on its own OK card
  "plugin.index.remove": "sealed card", // main sets card: asks when installs came from it
  "plugin.auth.signIn": "main-owned dialog", // a key only in the app's key dialog; a browser sign-in opens the provider's page
  "plugin.auth.signOut": "sealed card", // main sets card: the sign-out card
  "plugin.dev.add": "sealed card", // a picked folder only, and the core's development-folder card
  "plugin.dev.remove": "harmless change", // stops loading a development folder
  "plugin.grant.remove": "harmless change", // takes a picked file or folder back: the plugin no longer reaches it
  "plugin.setScope": "harmless change", // the user's own choice of where a plugin works (bots, agents, both); the manifest's stays the default
  "plugin.setPlace": "harmless change", // the user's own choice of which of their devices its tools run on; the manifest's stays the default
  "plugin.setComputers": "harmless change", // ticks the computers a plugin's server runs on; code already OK'd, the core cards anything that moves a host
  "plugin.confirmAdult": "sealed card", // the user's own statement that they are 18 or older, only on the sealed card (main sets card)
  "plugin.dev.renew": "sealed card", // main sets card: another 24 hours of code that reloads asks on the development-folder card
};

/** Params each method can be routed with from a part holding `cap` (the Plugins page's shaped ones included). */
function paramsFor(method: string, part: string, tokens: PickTokens, cap = ""): unknown {
  switch (method) {
    case "ui.set":
      return { patch: { appearance: "dark" } };
    case "ui.settings":
      return {};
    case "plugin.settings.get":
    case "plugin.settings.set":
      return { id: "tarot", key: "k", value: "v" };
    case "bot.setUserLayer":
      return { id: "alpha", patch: { theme: null } };
    case "plugin.install":
      return { source: { from: "folder", path: tokens.issue(part, "/picked/tarot", "plugin.install") } };
    case "plugin.dev.add":
      return { path: tokens.issue(part, "/picked/dev", "plugin.dev.add") };
    case "plugin.remove":
    case "plugin.update":
    case "plugin.pin":
      return { id: "tarot", pinned: true };
    case "plugin.auth.signIn":
    case "plugin.auth.signOut":
      return { id: "tarot", index: 0 };
    case "plugin.index.remove":
      return { url: "https://plugins.example.com/index.json" };
    case "plugin.dev.renew":
    case "plugin.dev.remove":
      return { path: "/picked/dev" };
    case "notify.setMuted":
      return { pluginId: "tarot", muted: true };
    case "ui.pick":
      return { kind: "folder", use: cap === "sessions.start" ? "agent.start" : "plugin.install" };
    case "ui.secret":
      return { id: cap === "bots.edit" ? "alpha" : "tarot", key: "token" };
    case "account.signIn":
      return { provider: "discord" };
    case "session.search":
      return { query: "words" };
    case "session.resend":
      return { session: "b_alpha" };
    case "conversation.messageAction":
      return { entry: "alpha#pin", session: "b_alpha", seq: 7 };
    case "app.openIn":
      return { what: { kind: "window" } };
    case "agent.listOutside": return { backend: "opencode" };
    case "agent.adoptOutside": return { token: "listed" };
    case "agent.finishProject":
      return { session: "s_code" };
    case "agent.start":
      return { backend: "moss-code", root: tokens.issue(part, join(homedir(), "projects", "new"), "agent.start") };
    case "session.labels": return { id: "s_code", of: ["call:c1"] };
    case "plugin.shown":
      return { open: ["office"], listed: ["office", "media"], opened: "office" };
    case "session.export":
    case "session.diff":
    case "session.outputs":
    case "session.context":
    case "session.nextMessages":
    case "session.pins":
    case "session.connectors":
    case "session.offers":
    case "session.startOver":
    case "session.addFolder":
    case "session.changeFolder":
    case "session.points":
    case "session.pointLook":
    case "session.changes":
    case "session.diffLines":
    case "session.turnChanges":
    case "session.branches":
    case "session.tasks":
    case "session.taskSteps":
    case "session.taskOutput":
    case "session.servers":
      // A bot's conversation for a holder of conversation.read, a code session for any other.
      return { id: cap === "conversation.read" ? "b_alpha" : "s_code" };
    default:
      return {};
  }
}

describe("the one settings list (G1) on the door", () => {
  const SETTINGS_CALLS = ["settings.list", "settings.choices", "settings.icon", "settings.set", "settings.openFile", "reads.list", "reads.deny", "reads.remove", "coding.list", "coding.get", "coding.set", "others.look", "others.take"] as const;
  const LEVEL = { id: "computer.level", value: "ask-risky", choices: [{ value: "read-only", title: "Read only" }, { value: "ask-risky", title: "Ask before risky actions" }, { value: "automatic", title: "Fully automatic", confirm: true }] };
  /** The settings part's call, with the engine's list answering `settings.list` and main's question answering `answer`. */
  function settingsRoute(o: { part?: string; caps?: string[]; method: string; params: unknown; answer?: boolean; noDialog?: boolean }) {
    const sent: { method: string; params: unknown }[] = [];
    const asked: unknown[] = [];
    const { r, logs } = route({
      tree: { windowId: 7, pluginId: o.part ?? SETTINGS_PART }, caps: o.caps ?? ["app.settings"], method: o.method, params: o.params, gesture: true,
      request: async (m, p) => { sent.push({ method: m, params: p }); return m === "settings.list" ? { computers: [{ computer: "Studio", self: true, entries: [LEVEL] }] } : { applied: true }; },
      ...(o.noDialog === true ? {} : { confirmFullyAutomatic: async (_w: number, q: unknown) => { asked.push(q); return o.answer === true; } }),
    });
    return { r, sent, asked, logs };
  }

  test("the bundled settings part reaches settings.list, settings.choices, settings.icon, settings.set and the read rules", async () => {
    expect(SETTINGS_PART).toBe("moss/settings");
    expect([...SETTINGS_LIST_CALLS].sort()).toEqual([...SETTINGS_CALLS].sort());
    for (const m of SETTINGS_CALLS) expect([m, needsOf(TREE_CALLS[m]!, {})]).toEqual([m, ["app.settings"]]);
    expect([TREE_CALLS["settings.list"]!.disposition, TREE_CALLS["settings.choices"]!.disposition, TREE_CALLS["settings.set"]!.disposition]).toEqual(["read", "read", "gesture"]);
    for (const [m, params] of [["settings.list", {}], ["settings.choices", { computer: "Studio", list: "models" }], ["settings.icon", { computer: "Studio", id: "opensky:com.example.notebook" }], ["settings.set", { computer: "Studio", id: "ui.appearance", value: "dark" }], ["reads.list", {}], ["reads.deny", { rule: "~/Private" }], ["reads.remove", { rule: "Read(~/Private/**)" }]] as const) {
      const { r, sent } = settingsRoute({ method: m, params });
      await routeCall(r);
      expect([m, sent.at(-1)?.method]).toEqual([m, m]);
    }
  });

  test("an installed plugin holding app.settings is refused settings.list, settings.choices, settings.icon and settings.set; nothing reaches the app's connection", async () => {
    for (const m of SETTINGS_CALLS) {
      const { r, sent } = settingsRoute({ part: "acme-settings", method: m, params: { computer: "Studio", id: "computer.level", value: "automatic", confirmed: true, list: "models" } });
      expect([m, await routeCall(r).then(() => "ok", (e: Error) => e.message)]).toEqual([m, `${m} is MOSS's own Settings page's`]);
      expect([m, sent]).toEqual([m, []]);
    }
  });

  test("no other part of the app gains these calls: no other bundled part, no bot editor, no installed plugin", async () => {
    const parts = readdirSync(BUNDLED).filter((n) => statSync(join(BUNDLED, n)).isDirectory()).map((n) => `moss/${n}`);
    expect(parts.length).toBeGreaterThan(3);
    // The bundled parts that hold app.settings: the settings part alone.
    expect(parts.filter((p) => capsOf(p).has("app.settings"))).toEqual([SETTINGS_PART]);
    for (const part of [...parts.filter((p) => p !== SETTINGS_PART), "bot-editor", "acme-settings"]) {
      for (const m of SETTINGS_CALLS) {
        // An installed plugin is given app.settings itself (its OK card's); the others hold what their manifests list.
        const { r, sent } = settingsRoute({ part, caps: part === "acme-settings" ? ["app.settings"] : [...capsOf(part)], method: m, params: {} });
        expect([part, m, await routeCall(r).then(() => "reached", () => "refused"), sent]).toEqual([part, m, "refused", []]);
      }
    }
    for (const m of SETTINGS_CALLS) expect([m, LAYER_METHODS.has(m)]).toEqual([m, false]);
  });

  test("a page's confirmed is dropped", async () => {
    const { r, sent, asked } = settingsRoute({ method: "settings.set", params: { computer: "Studio", id: "computer.level", value: "read-only", confirmed: true, as: "cli" } });
    await routeCall(r);
    expect(sent.at(-1)).toEqual({ method: "settings.set", params: { computer: "Studio", id: "computer.level", value: "read-only" } });
    expect(asked).toEqual([]);
  });

  test("every pin of one turn goes by one press", async () => {
    const sent: unknown[] = [];
    let presses = 1;
    const { r } = route({ tree: { windowId: 1, pluginId: "moss/conversation" }, method: "session.pin", params: { id: "s1", seqs: [4, 9], on: false }, gesture: true, request: async (m: string, p: unknown) => { sent.push([m, p]); return { ok: true }; } });
    r.takeGesture = () => presses-- > 0;
    expect(await routeCall(r)).toEqual({ ok: true });
    expect(sent).toEqual([["session.pin", { id: "s1", seq: 4, on: false }], ["session.pin", { id: "s1", seq: 9, on: false }]]);
  });

  test("the local model fetched anew with no room for both takes the answer given in its row, and asks nothing about levels", async () => {
    for (const confirmed of [true, undefined]) {
      const p = { computer: "Studio", id: "model.localFiles", value: "again", ...(confirmed === undefined ? {} : { confirmed }) };
      const sent: unknown[] = [], asked: unknown[] = [];
      const { r } = route({ tree: { windowId: 1, pluginId: SETTINGS_PART }, method: "settings.set", params: p, gesture: true, request: async (m: string, x: unknown) => { sent.push([m, x]); return { applied: true }; } });
      r.confirmFullyAutomatic = async (_w, q) => { asked.push(q); return false; };
      await routeCall(r);
      expect([sent, asked]).toEqual([[["settings.set", p]], []]);
    }
  });

  test("a raise to Fully automatic from the settings part asks once in the main process, and yes sets it, no leaves it", async () => {
    const yes = settingsRoute({ method: "settings.set", params: { computer: "Studio", id: "computer.level", value: "automatic" }, answer: true });
    await routeCall(yes.r);
    expect(yes.asked).toEqual([{ environment: "Studio", self: true, choice: "Fully automatic" }]);
    expect(yes.sent.at(-1)).toEqual({ method: "settings.set", params: { computer: "Studio", id: "computer.level", value: "automatic", confirmed: true } });
    const no = settingsRoute({ method: "settings.set", params: { computer: "Studio", id: "computer.level", value: "automatic", confirmed: true }, answer: false });
    expect(await routeCall(no.r).then(() => "ok", (e: Error) => e.message)).toBe("Fully automatic wasn't confirmed: nothing changed");
    expect(no.asked.length).toBe(1);
    expect(no.sent.map((x) => x.method)).toEqual(["settings.list"]);
    // With no dialog to ask, it is refused.
    const none = settingsRoute({ method: "settings.set", params: { computer: "Studio", id: "computer.level", value: "automatic" }, noDialog: true });
    expect(await routeCall(none.r).then(() => "ok", () => "refused")).toBe("refused");
    expect(none.sent.map((x) => x.method)).toEqual(["settings.list"]);
  });
});

describe("the door, table by table: what each entry needs, with what press", () => {
  test("every live entry is in the expectation table, and the table matches the door", () => {
    const live = Object.entries(TREE_CALLS).filter(([, c]) => c.disposition !== "card" && c.disposition !== "unserved").map(([m]) => m).sort();
    expect(live).toEqual(Object.keys(EXPECTED).sort());
  });

  test("every live entry's worst single call is classified: sealed card, main-owned dialog, read or harmless change", () => {
    const live = Object.entries(TREE_CALLS).filter(([, c]) => c.disposition !== "card" && c.disposition !== "unserved").map(([m]) => m);
    for (const m of live) expect([m, WORST[m]]).toEqual([m, expect.stringMatching(/^(sealed card|main-owned dialog|read|harmless change|starts a model turn|user's permission press)$/)]);
    expect(Object.keys(WORST).sort()).toEqual([...live].sort());
    // A read needs no gesture and a change from the Plugins page does; a read is never one that changes a thing.
    for (const [m, w] of Object.entries(WORST)) if (w === "read") expect([m, EXPECTED[m]!.gesture]).toEqual([m, false]);
  });

  test("only the bundled Settings page with a fresh press can join and show comparison words", async () => {
    const method = "device.pair.join";
    const calls: string[] = [];
    const result = { pairingId: "pair", peerName: "Studio", words: ["apple", "tree", "green", "field"] };
    const join = (gesture: boolean) => routeCall(route({
      tree: { windowId: 1, pluginId: SETTINGS_PART }, method, params: { code: "example" }, gesture,
      request: async (name) => { calls.push(name); return result; },
    }).r);
    await expect(join(false)).rejects.toThrow("only right after the user's own");
    expect(calls).toEqual([]);
    expect(await join(true)).toEqual(result);
    expect(calls).toEqual([method]);
  });

  test("each entry enforces its capabilities, press and Settings-only restrictions", async () => {
    for (const [method, want] of Object.entries(EXPECTED)) {
      expect([method, needsOf(TREE_CALLS[method]!, paramsFor(method, THIRD, new PickTokens())).slice().sort()]).toEqual([method, want.needs.slice().sort()]);
      expect([method, TREE_CALLS[method]!.disposition === "gesture"]).toEqual([method, want.gesture]);
      // plugins.manage carries plugins.read (IMPLIED_CAPABILITIES): its holder passes each read too.
      expect([method, [...(TREE_CALLS[method]!.needsAll ?? [])].sort()]).toEqual([method, [...(want.all ?? [])].sort()]);
      const holders = want.needs.length === 0 ? [""] : want.needs.includes("plugins.read") ? [...want.needs, "plugins.manage"] : want.needs;
      for (const cap of holders) {
        for (const gesture of [true, false]) {
          const tokens = new PickTokens();
          const calls: string[] = [];
          const { r } = route({ tree: { windowId: 1, pluginId: THIRD }, caps: [...(cap === "" ? [] : [cap]), ...(want.all ?? [])], method, params: paramsFor(method, THIRD, tokens, cap), gesture, tokens, pick: async () => join(homedir(), "picked", "folder"), openKey: async () => true, openGuide: async () => undefined, news: { page: () => "https://example.com/new", looked: () => undefined }, openLink: () => undefined, saveAs: async () => undefined, entries: () => PIN_ENTRY, request: async (m, p) => { calls.push(m); return appConnection(m, p); } });
          const ok = gesture || !want.gesture;
          const got = await routeCall(r).then(() => "ok", (e: Error) => e.message);
          // Another environment's folders and the person's repositories are MOSS's own page's, whatever an installed part holds.
          if (["session.move", "session.moveStatus", "session.moveGo", "session.moveStop", "session.moveCopy"].includes(method)) {
            expect([method, cap, gesture, got, calls]).toEqual([method, cap, gesture, ok ? "Moving a session is MOSS Code's own." : expect.stringContaining("only right after the user's own"), []]);
            continue;
          }
          if (["screen.works", "screen.work", "screen.take", "screen.giveBack"].includes(method)) {
            expect([method, cap, gesture, got, calls]).toEqual([method, cap, gesture, "What bots and sessions do at a computer is shown by MOSS's own parts.", []]);
            continue;
          }
          if (method === "app.installUpdate") {
            expect([method, cap, gesture, got, calls]).toEqual([method, cap, gesture, ok ? "Updating MOSS Code is its own window's." : expect.stringContaining("only right after the user's own"), []]);
            continue;
          }
          if (method.startsWith("coderoutines.")) {
            expect([method, cap, gesture, got, calls]).toEqual([method, cap, gesture, ok ? "Coding routines are MOSS Code's own." : expect.stringContaining("only right after the user's own"), []]);
            continue;
          }
          if (method.startsWith("projects.")) {
            expect([method, cap, gesture, got, calls]).toEqual([method, cap, gesture, ok ? "Projects are MOSS Code's own." : expect.stringContaining("only right after the user's own"), []]);
            continue;
          }
          if (method === "session.answerProposal") {
            expect([method, cap, gesture, got, calls]).toEqual([method, cap, gesture, ok ? "Starting a proposed session is MOSS Code's own." : expect.stringContaining("only right after the user's own"), []]);
            continue;
          }
          if (method === "terminal.runLine") {
            expect([method, cap, gesture, got, calls]).toEqual([method, cap, gesture, ok ? "Running a command of a reply is MOSS Code's own." : expect.stringContaining("only right after the user's own"), []]);
            continue;
          }
          if (method === "session.skipQuestion") {
            expect([method, cap, gesture, got, calls]).toEqual([method, cap, gesture, ok ? "Skipping a question is MOSS Code's own." : expect.stringContaining("only right after the user's own"), []]);
            const own = route({ tree: { windowId: 1, pluginId: CONVERSATION_PART }, method, params: { id: "s_code", callId: "c1" }, gesture, request: async (m, p) => JSON.stringify([m, p]) });
            expect(await routeCall(own.r).catch((e: Error) => e.message)).toEqual(gesture ? '["session.answer",{"id":"s_code","callId":"c1","answers":{},"skipped":true}]' : expect.stringContaining("only right after"));
            continue;
          }
          if (method === "session.answerPlan" || method === "session.planThen") {
            expect([method, cap, gesture, got, calls]).toEqual([method, cap, gesture, ok ? "Answering a plan is MOSS Code's own." : expect.stringContaining("only right after the user's own"), []]);
            continue;
          }
          if (["session.sideChat", "session.branch"].includes(method)) {
            expect([method, cap, gesture, got, calls]).toEqual([method, cap, gesture, ok ? "Side chats and branches are MOSS Code's own." : expect.stringContaining("only right after the user's own"), []]);
            continue;
          }
          if (["agent.folders", "agent.repositories", "agent.clone", "agent.cloneStatus", "agent.cloneStop"].includes(method)) {
            expect([method, cap, gesture, got, calls]).toEqual([method, cap, gesture, ok ? "Choosing an environment's folders is MOSS Code's own new session page's." : expect.stringContaining("only right after the user's own"), []]);
            continue;
          }
          if (method === "agent.listOutside" || method === "agent.adoptOutside") {
            expect([got, calls]).toEqual(["Saved agent sessions are available in MOSS Code's own session picker.", []]);
            const own = route({ tree: { windowId: 1, pluginId: "moss/sidebar" }, method, params: paramsFor(method, THIRD, tokens), gesture, request: async () => "ok" });
            expect(await routeCall(own.r).catch((e: Error) => e.message)).toEqual(gesture ? "ok" : expect.stringContaining("only right after"));
            continue;
          }
          // A third party cannot supply a pairing code, even when it holds devices.manage and a fresh press.
          if (SETTINGS_LIST_CALLS.has(method) || method === "device.pair.join") {
            expect([method, cap, gesture, got, calls]).toEqual([method, cap, gesture, `${method} is MOSS's own Settings page's`, []]);
            continue;
          }
          expect([method, cap, gesture, got]).toEqual([method, cap, gesture, ok ? "ok" : expect.stringContaining("only right after the user's own")]);
          if (!ok) expect([method, cap, calls]).toEqual([method, cap, []]);
        }
      }
      if (want.needs.length === 0 && want.all === undefined) continue;
      // With none: refused with the capability it needs, or (a method the `layer` role has) the layer door's own rules.
      const { r, calls } = route({ tree: { windowId: 1, pluginId: THIRD }, caps: ["files", "notify"], method, params: paramsFor(method, THIRD, new PickTokens()), gesture: true });
      const got = await routeCall(r).then((v) => v, (e: Error) => e.message);
      if (LAYER_METHODS.has(method)) expect([method, got, calls]).toEqual([method, "layer", ["layer"]]);
      else expect([method, got, calls]).toEqual([method, expect.stringContaining("capability"), []]);
      // A mount that acts in no plugin's name never gets the table: the layer door decides.
      const none = route({ tree: undefined, method, params: {}, gesture: true });
      expect(await routeCall(none.r)).toBe("layer");
    }
  });

  test("a plan's card: Start and Keep planning are the person's answer, and only a plan that goes on fully automatic is asked about", async () => {
    const make = (method: string, params: unknown, yes?: boolean) => {
      const calls: unknown[] = [];
      const own = route({ tree: { windowId: 1, pluginId: CONVERSATION_PART }, method, params, gesture: true, request: async (m, p) => { calls.push([m, p]); return m === "session.get" ? { session: { computer: "Studio" } } : m === "computer.list" ? { computers: [{ name: "Studio", link: "self" }] } : "ok"; } });
      if (yes !== undefined) own.r.confirmFullyAutomatic = async () => yes;
      return { calls, done: routeCall(own.r).catch((e: Error) => e.message) };
    };
    for (const [given, answer] of [[{ start: true }, "Start"], [{ start: false }, "Keep planning"], [{ start: false, words: "Smaller." }, "Smaller."]] as const) {
      const c = make("session.answerPlan", { id: "s", callId: "c", ...given });
      await c.done;
      expect(c.calls).toEqual([["session.answer", { id: "s", callId: "c", answers: { "Start with this plan?": answer } }]]);
    }
    const then = make("session.planThen", { id: "s", level: "ask" });
    await then.done;
    expect(then.calls).toEqual([["session.setLevel", { id: "s", level: "read-only", planning: { then: "ask" } }]]);
    const no = make("session.planThen", { id: "s", level: "automatic" }, false);
    expect(await no.done).toContain("wasn't confirmed");
    expect(no.calls.some((c) => (c as unknown[])[0] === "session.setLevel")).toBe(false);
    const yes = make("session.planThen", { id: "s", level: "automatic" }, true);
    await yes.done;
    expect(yes.calls.at(-1)).toEqual(["session.setLevel", { id: "s", level: "read-only", planning: { then: "automatic" }, confirmed: true }]);
  });

  test("no test or table names a bundled id to allow a call: the bundled parts pass by the capabilities their manifests list", async () => {
    // Every call each bundled part makes today, from its own manifest's capabilities.
    const makes: Record<string, string[]> = {
      [SETTINGS_PART]: ["settings.list", "settings.choices", "settings.icon", "settings.set", "settings.openFile", "reads.list", "reads.deny", "reads.remove", "coding.list", "coding.get", "coding.set", "others.look", "others.take", "device.rename", "ui.settings", "ui.set", "plugin.setEnabled", "plugin.logs", "plugin.list", "plugin.ui", "account.status", "tool.permissions", "tool.setPermission", "tool.setAvailability", "point.active.list", "point.active.set", "computer.list", "account.delete", "home.erase", "account.signIn", "account.signOut", "screen.permissions", "screen.ask", "cli.path.get", "cli.path.set", "release.status", "library.space"],
      [PLUGINS_PART]: ["plugin.install", "plugin.remove", "plugin.get", "plugin.settings.get", "plugin.settings.set", "ui.pick", "ui.secret", "plugin.logs", "notify.setMuted", "computer.list", "command.list"],
      [BOT_EDITOR_PART]: ["bot.setUserLayer", "models.list", "plugin.list", "plugin.ui", "ui.secret", "ui.settings"],
      [CONVERSATION_PART]: ["archive.history", "session.resend", "conversation.messageAction", "session.replyFileOpen", "session.skipQuestion", "session.answerPlan", "session.planThen", "session.answerProposal", "terminal.runLine"],
      [SHELL_PART]: ["session.closePrivate", "session.search", "account.status", "computer.list", "agent.backends", "agent.start", "ui.pick"],
      "moss/sidebar": ["agent.listOutside", "agent.adoptOutside", "account.status", "computer.list", "session.delete", "session.organize", "session.read", "session.programs", "app.update", "app.installUpdate"],
      "moss/panel": ["session.outputs", "session.context", "session.connectors", "session.keepAwake", "session.setPlugin", "computer.list", "session.changes", "session.branches", "session.switchBranch", "session.createPr", "session.unlinkPr", "session.connectorSignIn", "session.tasks", "session.taskSteps", "session.taskOutput", "session.stopTask", "session.clearTasks", "session.outputOpen", "library.list", "library.preview", "library.read", "library.own", "library.place", "library.open", "library.space", "library.remove"],
      "moss/canvas": ["app.news", "app.openNews"],
      "moss/browser-view": ["session.servers"],
      "moss/panel-diff": ["session.diff", "session.diffLines", "session.turnChanges", "session.markSeen"],
      "moss/archive": ["archive.list", "archive.history"],
    };
    for (const [part, methods] of Object.entries(makes)) for (const m of methods) expect([part, m, verdict(part, m, paramsFor(m, part, new PickTokens(), part === BOT_EDITOR_PART ? "bots.edit" : part === SHELL_PART ? "sessions.start" : "")).ok]).toEqual([part, m, true]);
    const src = readFileSync(join(import.meta.dir, "../src/main/ui/tree-calls.ts"), "utf8");
    // The one bundled id the door names: the settings part, for the settings list and entering a pairing code (SETTINGS_PART).
    expect(src.match(/"moss\/[a-z-]+"/g)).toEqual(['"moss/settings"']);
  });

  // The parts' own tests have a stand-in engine that answers whatever it is asked, so a button whose call this door refuses looks right there and does
  // nothing in the app (the small window's Stop, 12-26). Read from the sources, so that the next one is red here.
  test("every engine call a bundled part's code names is one the door lets that part make", () => {
    const { readdirSync, statSync } = require("node:fs") as typeof import("node:fs");
    const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const f = join(dir, n); return statSync(f).isDirectory() ? files(f) : /\.tsx?$/.test(n) ? [f] : []; });
    // Calls the door takes by what they are for: one of these ways is enough here.
    const ways: Record<string, unknown[]> = {
      "ui.pick": [{ kind: "folder", use: "agent.start" }, { kind: "folder", use: "plugin.install" }],
      "agent.folders": [{ computer: "Studio" }, { computer: "Studio", for: "session.addFolder" }],
    };
    // A plugin's own sign-ins, which any part may read of its own; and what the Settings page has in MOSS alone, which asks through MOSS's own door.
    const otherwise = new Set(["plugin.auth.list", ...["sandbox.state", "sandbox.setup", "secret.saved", "secret.save", "secret.remove"].map((m) => `settings ${m}`)]);
    const refused: string[] = [];
    let seen = 0;
    for (const name of readdirSync(BUNDLED)) {
      let client: string[] = [];
      try { client = files(join(BUNDLED, name, "client")); } catch { continue; }
      // (Settings' `places.ts` names calls to say where each one's setting stands; `bot.edit` in its types is a button's own name.)
      for (const f of client.filter((x) => !/settings\/client\/(places|types)\.ts$/.test(x.replaceAll("\\", "/")))) for (const [, m] of readFileSync(f, "utf8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "").matchAll(/["'`]([a-z]+(?:\.[a-zA-Z]+)+)["'`]/g)) {
        if (!MOSS_METHODS.has(m!) && !Object.hasOwn(TREE_CALLS, m!)) continue;
        seen++;
        if (otherwise.has(m!) || otherwise.has(`${name} ${m}`) || LAYER_METHODS.has(m!) || (`moss/${name}` === SETTINGS_PART && SETTINGS_LIST_CALLS.has(m!))) continue;
        if (!(ways[m!] ?? [paramsFor(m!, `moss/${name}`, new PickTokens(), "")]).some((p) => verdict(`moss/${name}`, m!, p).ok)) refused.push(`${name}: ${m}`);
      }
    }
    expect(seen).toBeGreaterThan(100);
    expect([...new Set(refused)].sort()).toEqual([]);
  });

  test("every bundled part that opens a place in the main window (useOpen) holds shell.control, as any plugin must (mayOpen)", () => {
    const { readdirSync, statSync } = require("node:fs") as typeof import("node:fs");
    const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const f = join(dir, n); return statSync(f).isDirectory() ? files(f) : /\.tsx?$/.test(n) ? [f] : []; });
    const openers: string[] = [];
    for (const name of readdirSync(BUNDLED)) {
      let client: string[] = [];
      try { client = files(join(BUNDLED, name, "client")); } catch { continue; }
      if (client.some((f) => !/\/sdk\.tsx?$/.test(f) && /\buseOpen\(\)/.test(readFileSync(f, "utf8")))) openers.push(`moss/${name}`);
    }
    expect(openers.length).toBeGreaterThan(0);
    for (const id of openers) expect([id, capsOf(id).has("shell.control")]).toEqual([id, true]);
  });

  test("plugin.settings: a call naming a bot is its Edit page's (bots.edit, the bot's own plugin); any other plugin's settings are plugins.read's and plugins.manage's", async () => {
    expect(verdict(BOT_EDITOR_PART, "plugin.settings.get", { id: "alpha", bot: "alpha" })).toMatchObject({ ok: true, by: "bots.edit" });
    expect(verdict(BOT_EDITOR_PART, "plugin.settings.set", { id: "tarot", key: "k", value: "v" })).toMatchObject({ ok: false, owned: false });
    // The Plugins page holds plugins.manage, not bots.edit: a bot it names is dropped (pageParams), any plugin's account value.
    expect(verdict(PLUGINS_PART, "plugin.settings.set", { id: "alpha", bot: "alpha", key: "k", value: "v" })).toMatchObject({ ok: true, by: "plugins.manage" });
    expect(treeVerdict(["files"], "plugin.settings.get", { id: "alpha", bot: "alpha" })).toMatchObject({ ok: false, why: "plugin.settings.get needs the bots.edit or plugins.read capability" });
    for (const method of ["plugin.settings.get", "plugin.settings.set"]) {
      const page = route({
        tree: { windowId: 1, pluginId: "moss/settings" }, method, params: { id: "moss/provider-gcp", key: "project", value: "x" }, gesture: true,
        request: async (m) => (m === "plugin.get" ? { plugin: { id: "moss/provider-gcp", manifest: { settings: { project: { type: "string" } } } } } : "app"),
      });
      expect(await routeCall(page.r)).toBe("app");
    }
  });
});

// The waifucave account's sign-in and sign-out go through the door `account.delete` does: the settings part's `data.delete`, each
// on the person's own press; a sign-in's page is opened by main (https only) and the part never sees it.
describe("the Screen panel's calls", () => {
  const CALLS = ["screen.remote.displays", "screen.remote.watch", "screen.remote.stop"] as const;
  const params = (m: string) => (m === "screen.remote.stop" ? { session: "sr_1" } : m === "screen.remote.watch" ? { computer: "Studio", display: 1 } : { computer: "Studio" });

  test("the bundled Screen panel holds screen.remote and gets each of the three, the watch on a press", async () => {
    expect(capsOf("moss/screen-view").has("screen.remote")).toBe(true);
    for (const m of CALLS) {
      const calls: string[] = [];
      const { r } = route({ tree: { windowId: 1, pluginId: "moss/screen-view" }, method: m, params: params(m), gesture: true, request: async (n) => { calls.push(n); return "app"; } });
      expect([m, await routeCall(r)]).toEqual([m, "app"]);
      expect(calls).toEqual([m]);
    }
  });

  test("a part without screen.remote is refused for each, and nothing reaches the app's connection", async () => {
    for (const part of ["moss/settings", "moss/browser-view"]) {
      for (const m of CALLS) {
        const calls: string[] = [];
        const { r } = route({ tree: { windowId: 1, pluginId: part }, method: m, params: params(m), gesture: true, request: async (n) => { calls.push(n); return "app"; } });
        await expect(routeCall(r)).rejects.toThrow("capability");
        expect(calls).toEqual([]);
      }
    }
  });

  test("the calls about a computer in use are MOSS's own parts': another plugin is refused each, also with screen.remote", async () => {
    for (const m of ["screen.works", "screen.work", "screen.take", "screen.giveBack"]) {
      const calls: string[] = [], request = async (n: string) => { calls.push(n); return "app"; };
      expect(await routeCall(route({ tree: { windowId: 1, pluginId: "moss/screen-view" }, method: m, params: {}, gesture: false, request }).r)).toBe("app");
      await expect(routeCall(route({ tree: { windowId: 1, pluginId: "acme-screens" }, caps: ["screen.remote"], method: m, params: {}, gesture: true, request }).r)).rejects.toThrow("shown by MOSS's own parts");
      expect(calls).toEqual([m]);
    }
  });

  test("watching outside the person's press is refused; the display list and the stop need none", async () => {
    const watch = route({ tree: { windowId: 1, pluginId: "moss/screen-view" }, method: "screen.remote.watch", params: params("screen.remote.watch"), gesture: false });
    await expect(routeCall(watch.r)).rejects.toThrow("only right after the user's own");
    for (const m of ["screen.remote.displays", "screen.remote.stop"]) {
      const { r } = route({ tree: { windowId: 1, pluginId: "moss/screen-view" }, method: m, params: params(m), gesture: false });
      expect([m, await routeCall(r)]).toEqual([m, "app"]);
    }
  });

  test("the Screen panel's environment list is already in the table (environments.read), and the panel holds it", () => {
    expect(TREE_CALLS["computer.list"]?.needs).toBe("computers.read");
    expect(capsOf("moss/screen-view").has("computers.read")).toBe(true);
  });
});

describe("the account's sign-in and sign-out", () => {
  const SETTINGS = { windowId: 1, pluginId: "moss/settings" };
  const go = (method: string, over: Partial<Parameters<typeof route>[0]> & { url?: unknown } = {}) => {
    const sent: [string, unknown][] = [];
    const opened: string[] = [];
    const { url, ...rest } = over;
    const { r, logs } = route({
      tree: SETTINGS, method, params: method === "account.signIn" ? { provider: "discord" } : {}, gesture: true,
      request: async (m, p) => { sent.push([m, p]); return m === "account.signIn" ? { url: url ?? "https://accounts.example.test/start" } : { ok: true }; },
      openLink: (u) => { opened.push(u); },
      ...rest,
    });
    return { run: routeCall(r).then((v) => v, (e: Error) => e.message), sent, opened, logs };
  };

  test("Settings signs in with Discord or Google on the person's press: the engine is asked once, its page is opened once, and the part is told only that it opened", async () => {
    for (const provider of ["discord", "google"]) {
      const c = go("account.signIn", { params: { provider } });
      expect(await c.run).toEqual({ opened: true });
      expect(c.sent).toEqual([["account.signIn", { provider }]]);
      expect(c.opened).toEqual(["https://accounts.example.test/start"]);
    }
  });

  test("a provider reached with the account is turned on and the account's page opens, by one press", async () => {
    let presses = 1;
    const c = go("account.signIn", { params: { provider: "google", use: { id: "moss/model-moss-cloud", index: 0 } }, takeGesture: () => presses-- > 0 } as never);
    expect(await c.run).toEqual({ opened: true });
    expect(c.sent).toEqual([["plugin.auth.signIn", { id: "moss/model-moss-cloud", index: 0 }], ["account.signIn", { provider: "google" }]]);
    expect(c.opened).toHaveLength(1);
    const refused = go("account.signIn", { params: { provider: "google", use: { id: "moss/model-moss-cloud", index: 0 } }, request: async () => { throw new Error("MOSS Cloud isn't open to this account yet."); } });
    expect(await refused.run).toBe("MOSS Cloud isn't open to this account yet.");
    expect(refused.opened).toEqual([]);
    const other = go("account.signIn", { tree: { windowId: 1, pluginId: THIRD }, caps: ["data.delete"], params: { provider: "google", use: { id: "notes", index: 0 } } });
    expect(await other.run).toContain("plugins.manage");
    expect(other.sent).toEqual([]);
  });

  test("Settings signs out on the person's press", async () => {
    const c = go("account.signOut");
    expect(await c.run).toEqual({ ok: true });
    expect(c.sent).toEqual([["account.signOut", {}]]);
  });

  test("with no key press or click just before, neither call reaches the engine and nothing is opened", async () => {
    for (const method of ["account.signIn", "account.signOut"]) {
      const c = go(method, { gesture: false });
      expect(await c.run).toContain("only right after the user's own key press or click");
      expect(c.sent).toEqual([]);
      expect(c.opened).toEqual([]);
    }
  });

  test("a part whose plugin lacks data.delete is refused, as for account.delete; so is a mount that acts in no plugin's name", async () => {
    for (const method of ["account.signIn", "account.signOut", "account.delete"]) {
      for (const tree of [{ windowId: 1, pluginId: "moss/composer" }, { windowId: 1, pluginId: THIRD }]) {
        const c = go(method, { tree, params: { provider: "discord" } });
        expect([method, tree.pluginId, await c.run]).toEqual([method, tree.pluginId, `${method} needs the data.delete capability`]);
        expect(c.sent).toEqual([]);
        expect(c.opened).toEqual([]);
      }
      expect(await go(method, { tree: undefined }).run).toBe("layer");
    }
    // A part that holds data.delete passes, whichever plugin it is.
    expect(await go("account.signOut", { tree: { windowId: 1, pluginId: THIRD }, caps: ["data.delete"] }).run).toEqual({ ok: true });
  });

  test("only Discord and Google: another provider is refused before the engine is asked", async () => {
    for (const params of [{ provider: "email" }, { provider: "github" }, {}, undefined]) {
      const c = go("account.signIn", { params });
      expect(await c.run).toBe("sign in with Discord or Google");
      expect(c.sent).toEqual([]);
    }
  });

  test("a page that is not an https address is not opened, and the refusal says so", async () => {
    for (const url of ["http://accounts.example.test/start", "javascript:alert(1)", "file:///etc/hosts", "not an address", 7]) {
      const c = go("account.signIn", { url });
      expect(await c.run).toContain("isn't a secure web address");
      expect(c.opened).toEqual([]);
    }
  });

  test("an app with no opener refuses before it asks the engine to start a sign-in", async () => {
    const c = go("account.signIn", { openLink: undefined });
    expect(await c.run).toContain("can't open a sign-in page");
    expect(c.sent).toEqual([]);
  });
});

describe("a plugin's sign-in that goes on in the browser", () => {
  const go = (answer: unknown, over: Partial<Parameters<typeof route>[0]> = {}) => {
    const opened: string[] = [];
    let presses = 1;
    const { r } = route({
      tree: { windowId: 1, pluginId: "moss/plugin-index" }, method: "plugin.auth.signIn", params: { id: "notes", index: 0 }, gesture: true,
      request: async () => answer, openLink: (u) => { opened.push(u); }, ...over,
    });
    r.takeGesture = () => presses-- > 0;
    return { run: routeCall(r).then((v) => v, (e: Error) => e.message), opened };
  };

  test("one press does it all: the engine is asked, the app opens its page, and the part hears the state without the address", async () => {
    const c = go({ state: "refreshing", authorizeUrl: "https://notes.example/authorize?x=1" });
    expect(await c.run).toEqual({ state: "refreshing" });
    expect(c.opened).toEqual(["https://notes.example/authorize?x=1"]);
    const local = go({ state: "refreshing", authorizeUrl: "http://127.0.0.1:4100/authorize" });
    expect(await local.run).toEqual({ state: "refreshing" });
    expect(local.opened).toHaveLength(1);
  });

  test("a sign-in with no page is answered as it is", async () => {
    const c = go({ state: "signed-in" });
    expect([await c.run, c.opened]).toEqual([{ state: "signed-in" }, []]);
  });

  test("a page that isn't opened is said: an address that isn't secure, or an app that opens none", async () => {
    for (const url of ["http://notes.example/authorize", "javascript:alert(1)", "not an address"]) {
      const c = go({ state: "refreshing", authorizeUrl: url });
      expect([await c.run, c.opened]).toEqual(["The sign-in page wasn't opened, because its address isn't a secure web address.", []]);
    }
    expect(await go({ state: "refreshing", authorizeUrl: "https://notes.example/authorize" }, { openLink: undefined }).run).toBe("This app can't open a sign-in page in your browser.");
  });
});

describe("a part's own sign-ins", () => {
  const ask = (id: unknown, method = "plugin.auth.list") => {
    const sent: unknown[] = [];
    const { r } = route({
      tree: { windowId: 1, pluginId: "acme-widgets" }, method, params: { id, extra: true }, gesture: true,
      request: async (m, p) => { sent.push([m, p]); return { auth: [] }; },
    });
    return { r, sent };
  };

  test("a part reads whether its own keys are saved, with no capability", async () => {
    const own = ask("acme-widgets");
    expect(await routeCall(own.r)).toEqual({ auth: [] });
    expect(own.sent).toEqual([["plugin.auth.list", { id: "acme-widgets" }]]);
  });

  test("another plugin's sign-ins, and changing its own, are refused as before", async () => {
    for (const c of [ask("luna-models"), ask(undefined), ask("acme-widgets", "plugin.auth.signIn"), ask("acme-widgets", "plugin.auth.signOut"), ask("acme-widgets", "plugin.get")]) {
      await expect(routeCall(c.r)).rejects.toThrow("capability");
      expect(c.sent).toEqual([]);
    }
  });
});

describe("the Plugins page's calls as main sends them", () => {
  const page = (method: string, params: unknown, extra: Partial<TreeRoute> = {}) => {
    const sent: unknown[] = [];
    const looked: string[] = [];
    const { r, logs } = route({
      tree: { windowId: 1, pluginId: PLUGINS_PART }, method, params, gesture: true,
      request: async (m, p) => {
        if (m === "plugin.get" || m === "plugin.auth.list") { looked.push(m); return appConnection(m); }
        sent.push(p);
        return "app";
      },
      ...extra,
    });
    return { r, sent, logs, looked };
  };

  test("a folder is never a path from the page: only a token from main's picker, once, for this part", async () => {
    const tokens = new PickTokens();
    const raw = page("plugin.install", { source: { from: "folder", path: "/Users/someone/evil" } }, { tokens });
    await expect(routeCall(raw.r)).rejects.toThrow("comes from the folder picker");
    expect(raw.sent).toEqual([]);
    const token = tokens.issue(PLUGINS_PART, "/picked/tarot", "plugin.install");
    const ok = page("plugin.install", { source: { from: "folder", path: token } }, { tokens });
    await routeCall(ok.r);
    expect(ok.sent).toEqual([{ source: { from: "folder", path: "/picked/tarot" } }]);
    // Once only.
    const again = page("plugin.install", { source: { from: "folder", path: token } }, { tokens });
    await expect(routeCall(again.r)).rejects.toThrow("comes from the folder picker");
    // Another part's token, an expired one: refused.
    expect(tokens.redeem(tokens.issue("moss/settings", "/x", "plugin.install"), PLUGINS_PART, "plugin.install")).toBeUndefined();
    let now = 0;
    const timed = new PickTokens(() => now);
    const t = timed.issue(PLUGINS_PART, "/x", "plugin.install");
    now = PICK_TOKEN_MS + 1;
    expect(timed.redeem(t, PLUGINS_PART, "plugin.install")).toBeUndefined();
    // A wrapped folder the same; pasted config text and an npm name pass as written (what the card then shows).
    const wrapped = page("plugin.install", { source: { from: "wrap", kind: "claude-plugin", value: "/Users/someone/evil" } }, { tokens });
    await expect(routeCall(wrapped.r)).rejects.toThrow("comes from the folder picker");
    const pasted = page("plugin.install", { source: { from: "wrap", kind: "mcp-config", value: "{\"mcpServers\":{}}" } }, { tokens });
    await routeCall(pasted.r);
    expect(pasted.sent).toEqual([{ source: { from: "wrap", kind: "mcp-config", value: "{\"mcpServers\":{}}" } }]);
    const listed = page("plugin.install", { source: { from: "wrap", kind: "mcp-url", value: "https://mcp.notes.example/mcp" }, connect: true, more: 1 }, { tokens });
    await routeCall(listed.r);
    expect(listed.sent).toEqual([{ source: { from: "wrap", kind: "mcp-url", value: "https://mcp.notes.example/mcp" }, connect: true }]);
    const npm = page("plugin.install", { source: { from: "npm", name: "moss-tarot", version: "1.0.0" } }, { tokens });
    await routeCall(npm.r);
    expect(npm.sent).toEqual([{ source: { from: "npm", name: "moss-tarot", version: "1.0.0" } }]);
  });

  test("starting from a part (spec revision 20, §9.5): model, effort and a first message go through; a first message needs user.send as well; nothing else does", async () => {
    const tokens = new PickTokens();
    const sent: unknown[][] = [];
    const shown: unknown[][] = [];
    const go = async (caps: string[], params: unknown) => {
      const { r } = route({ tree: { windowId: 1, pluginId: THIRD }, caps, method: "agent.start", params, gesture: true, tokens, request: async (m, p) => { sent.push([m, p]); return appConnection(m, p); } });
      r.openSession = (w, id) => void shown.push([w, id]);
      try { return await routeCall(r); } catch (e) { return (e as Error).message; }
    };
    const root = () => tokens.issue(THIRD, join(homedir(), "projects", "moss"), "agent.start");
    expect(await go(["sessions.start"], { backend: "codex", root: root(), model: "gpt-6", effort: "high" })).toEqual({ session: "s_new" });
    expect(shown).toEqual([[1, "s_new"]]);
    expect(sent.at(-1)).toEqual(["agent.start", { backend: "codex", computer: "Studio", root: "home/Studio/projects/moss", model: "gpt-6", effort: "high" }]);
    expect(await go(["sessions.start"], { backend: "codex", root: root(), prompt: "hello" })).toBe("a first message takes the user.send capability as well as sessions.start");
    expect(await go(["sessions.start", "user.send"], { backend: "codex", root: root(), prompt: "hello" })).toEqual({ session: "s_new" });
    expect(sent.at(-1)).toEqual(["agent.start", { backend: "codex", computer: "Studio", root: "home/Studio/projects/moss", prompt: "hello" }]);
    expect(await go(["sessions.start", "user.send"], { backend: "codex", root: root(), computer: "Laptop" })).toMatch(/not computer/);
    expect(await go(["sessions.start", "user.send"], { backend: "codex", root: root(), effort: "x; rm" })).toBe("which effort?");
    expect(await go(["sessions.start", "user.send"], { backend: "codex", root: root(), prompt: "" })).toBe("what should the first message say?");
  });

  test("agent.recent gives no folder; ui.pick {recent, dialog:false} gives this environment's still-existing recent folders as tokens, with no press and no dialog", async () => {
    const tokens = new PickTokens();
    const made = mkdtempSync(join(homedir(), ".moss-recent-test-"));
    try {
      const sent: unknown[][] = [];
      const req = async (m: string, p?: unknown) => { sent.push([m, p]); return m === "agent.recent" ? { backend: "codex", roots: [{ root: `home/Studio/${made.slice(homedir().length + 1)}`, at: 3 }, { root: "home/Studio/projects/gone-b", at: 2 }, { root: "home/Laptop/projects/other", at: 1 }, { root: "home/Studio/../../etc", at: 1 }] } : appConnection(m, p); };
      const rec = route({ tree: { windowId: 1, pluginId: THIRD }, caps: ["sessions.start"], method: "agent.recent", params: {}, gesture: false, tokens, request: req });
      expect(await routeCall(rec.r)).toEqual({ backend: "codex", folders: 4 });
      const noDialog = route({ tree: { windowId: 1, pluginId: THIRD }, caps: ["sessions.start"], method: "ui.pick", params: { kind: "folder", use: "agent.start", recent: true, dialog: false }, gesture: false, tokens, pick: async () => { throw new Error("no dialog"); }, request: req });
      const got = (await routeCall(noDialog.r)) as { cancelled: boolean; recent: { token: string; name: string }[] };
      expect(got.recent.map((x) => x.name)).toEqual([basename(made)]);
      expect(JSON.stringify(got)).not.toContain(homedir());
      expect(tokens.redeem(got.recent[0]!.token, THIRD, "agent.start")).toBe(made);
      // Another use, or a part without sessions.start, gets nothing.
      const other = route({ tree: { windowId: 1, pluginId: PLUGINS_PART }, caps: ["plugins.manage"], method: "ui.pick", params: { kind: "folder", use: "plugin.install", recent: true, dialog: false }, gesture: false, tokens, request: req });
      await expect(routeCall(other.r)).rejects.toThrow();
    } finally {
      rmSync(made, { recursive: true, force: true });
    }
  });

  test("app.openSetup: the setup guide again, from a holder of app.settings, on the user's press; no setup page in the app: refused", async () => {
    let opened = 0;
    const call = (gesture: boolean, caps: string[], hook = true) => route({ tree: { windowId: 1, pluginId: THIRD }, caps, method: "app.openSetup", params: {}, gesture, ...(hook ? { openGuide: async () => { opened++; } } : {}) }).r;
    expect(await routeCall(call(true, ["app.settings"]))).toEqual({ opened: true });
    expect(opened).toBe(1);
    await expect(routeCall(call(false, ["app.settings"]))).rejects.toThrow("only right after the user's own");
    await expect(routeCall(call(true, ["files"]))).rejects.toThrow("capability");
    await expect(routeCall(call(true, ["app.settings"], false))).rejects.toThrow("no setup guide");
    expect(opened).toBe(1);
  });

  test("app.update and app.installUpdate: where a downloaded update stands; only the person's press in MOSS Code's own window installs it", async () => {
    const did: string[] = [];
    const appUpdate = { read: (id: string) => { did.push(`read ${id}`); return { state: "ready" as const }; }, press: () => { did.push("press"); return { state: "installing" as const }; } };
    const call = (method: string, pluginId: string, gesture: boolean, there = true) => routeCall(route({ tree: { windowId: 1, pluginId }, caps: ["shell.control"], method, params: {}, gesture, ...(there ? { appUpdate } : {}) }).r);
    expect(await call("app.update", "moss/sidebar", false)).toEqual({ state: "ready" });
    await expect(call("app.installUpdate", "moss/sidebar", false)).rejects.toThrow("only right after the user's own");
    await expect(call("app.installUpdate", THIRD, true)).rejects.toThrow("its own window's");
    expect(did).toEqual(["read moss/sidebar"]);
    expect(await call("app.installUpdate", "moss/sidebar", true)).toEqual({ state: "installing" });
    expect(did).toEqual(["read moss/sidebar", "press"]);
    expect(await call("app.update", "moss/sidebar", false, false)).toEqual({ state: "none" });
  });

  test("app.news and app.openNews: whether an update has something to show; its page opens on the person's press, and never one the page named", async () => {
    const did: string[] = [];
    let page: string | undefined = "https://example.com/v2";
    const call = (method: string, gesture = true) => routeCall(route({ tree: { windowId: 1, pluginId: THIRD }, caps: ["shell.control"], method, params: { url: "https://example.com/other" }, gesture, news: { page: () => page, looked: () => { did.push("looked"); page = undefined; } }, openLink: (u) => { did.push(u); } }).r);
    expect(await call("app.news", false)).toEqual({ any: true });
    await expect(call("app.openNews", false)).rejects.toThrow("only right after the user's own");
    expect(await call("app.openNews")).toEqual({ opened: true });
    expect([did, await call("app.news")]).toEqual([["https://example.com/v2", "looked"], { any: false }]);
    await expect(call("app.openNews")).rejects.toThrow("nothing new");
  });

  test("app.openIn (Open in MOSS): the other program's window or a bot, from a holder of shell.control (a bot also bots.read), on the user's press; the page never names the program", async () => {
    const sent: unknown[][] = [];
    const go = async (caps: string[], params: unknown, gesture = true) => {
      const { r } = route({ tree: { windowId: 1, pluginId: THIRD }, caps, method: "app.openIn", params, gesture, request: async (m, p) => { sent.push([m, p]); return { opened: true, started: false }; } });
      try { return await routeCall(r); } catch (e) { return (e as Error).message; }
    };
    expect(await go(["shell.control"], { what: { kind: "window" } })).toEqual({ opened: true, started: false });
    expect(sent.at(-1)).toEqual(["app.openIn", { program: "moss", what: { kind: "window" } }]);
    expect(await go(["shell.control"], { what: { kind: "bot", bot: "luna" } })).toBe("opening a bot takes the bots.read capability as well as shell.control");
    expect(await go(["shell.control", "bots.read"], { what: { kind: "bot", bot: "luna" } })).toEqual({ opened: true, started: false });
    expect(sent.at(-1)).toEqual(["app.openIn", { program: "moss", what: { kind: "bot", bot: "luna" } }]);
    const n = sent.length;
    expect(await go(["shell.control", "bots.read"], { program: "code", what: { kind: "window" } })).toMatch(/place only/);
    expect(await go(["shell.control", "bots.read"], { what: { kind: "bot", bot: "../x" } })).toMatch(/a window, a bot/);
    expect(await go(["bots.read"], { what: { kind: "window" } })).toMatch(/shell\.control/);
    expect(await go(["shell.control"], { what: { kind: "window" } }, false)).toMatch(/key press or click/);
    expect(sent.length).toBe(n);
  });

  test("app.openIn at a session: MOSS Code's own, brought forward by main for a holder of shell.control, on the user's press", async () => {
    const shown: string[] = [], sent: string[] = [];
    const go = async (caps: string[], session: string, gesture = true, showSession = async (id: string) => { shown.push(id); }) => {
      const { r } = route({ tree: { windowId: 1, pluginId: THIRD }, caps, method: "app.openIn", params: { what: { kind: "session", session } }, gesture, request: async (m) => { sent.push(m); return {}; } });
      try { return await routeCall({ ...r, showSession }); } catch (e) { return (e as Error).message; }
    };
    expect(await go(["shell.control"], "agent_1")).toEqual({ opened: true, started: false });
    expect(await go(["shell.control"], "agent_1", true, async () => { throw new Error("Not connected"); })).toEqual({ opened: false, refused: "MOSS Code didn't open it." });
    expect(await go(["sessions.read"], "agent_1")).toMatch(/shell\.control/);
    expect(await go(["shell.control"], "agent_1", false)).toMatch(/key press or click/);
    expect(await go(["shell.control"], "../x y")).toMatch(/a session/);
    expect([shown, sent]).toEqual([["agent_1"], []]);
  });

  test("ui.pick: main's dialog, a token and the name back, never the path; cancelled says so", async () => {
    const tokens = new PickTokens();
    const picked = page("ui.pick", { kind: "folder", use: "plugin.install" }, { tokens, pick: async () => "/Users/someone/Plugins/tarot" });
    const got = (await routeCall(picked.r)) as { token: string; name: string };
    expect(got.name).toBe("tarot");
    expect(JSON.stringify(got)).not.toContain("/Users");
    expect(tokens.redeem(got.token, PLUGINS_PART, "plugin.install")).toBe("/Users/someone/Plugins/tarot");
    const cancelled = page("ui.pick", { kind: "folder", use: "plugin.install" }, { tokens, pick: async () => undefined });
    expect(await routeCall(cancelled.r)).toEqual({ cancelled: true });
    const noGesture = route({ tree: { windowId: 1, pluginId: PLUGINS_PART }, method: "ui.pick", params: { kind: "folder", use: "plugin.install" }, gesture: false, tokens, pick: async () => "/x" });
    await expect(routeCall(noGesture.r)).rejects.toThrow("only right after");
  });

  test("a development folder only from a pick token (the core's card stays)", async () => {
    const tokens = new PickTokens();
    const raw = page("plugin.dev.add", { path: "/Users/someone/dev" }, { tokens });
    await expect(routeCall(raw.r)).rejects.toThrow("comes from the folder picker");
    const ok = page("plugin.dev.add", { path: tokens.issue(PLUGINS_PART, "/picked/dev", "plugin.dev.add") }, { tokens });
    await routeCall(ok.r);
    expect(ok.sent).toEqual([{ path: "/picked/dev" }]);
  });

  test("a key never passes the page: a secret setting is refused by main (the kind from the registry) and carries noSecret; a sign-in's key too", async () => {
    // A plain setting goes with noSecret (the core refuses a key again, and cards a templated one); the page's own
    // card or noSecret is replaced.
    const plain = page("plugin.settings.set", { id: "tarot", key: "region", value: "us", noSecret: false, card: false });
    await routeCall(plain.r);
    expect(plain.sent).toEqual([{ id: "tarot", key: "region", value: "us", noSecret: true }]);
    expect(plain.looked).toEqual(["plugin.get"]);
    // The key: refused before the core sees a value, whatever the page says the field is.
    for (const value of ["sk-new", null, ""]) {
      const key = page("plugin.settings.set", { id: "tarot", key: "token", value, type: "string" });
      await expect(routeCall(key.r)).rejects.toThrow("only in MOSS's own key dialog");
      expect(key.sent).toEqual([]);
    }
    // A sign-in from the page takes no key; a browser sign-in passes as id and index.
    const withKey = page("plugin.auth.signIn", { id: "tarot", index: 0, key: "sk-new" });
    await expect(routeCall(withKey.r)).rejects.toThrow("only in MOSS's own key dialog");
    expect(withKey.sent).toEqual([]);
    const browser = page("plugin.auth.signIn", { id: "tarot", index: 1, extra: true });
    await routeCall(browser.r);
    expect(browser.sent).toEqual([{ id: "tarot", index: 1 }]);
  });

  test("a setting from the page is id, key and value only, and the value fits the field's kind (main reads the kind; the page's word for it is ignored)", async () => {
    const fields: Record<string, Record<string, unknown>> = {
      region: { type: "string" }, size: { type: "number", min: 1, max: 9 }, on: { type: "boolean" },
      order: { type: "enum", options: ["newest", { value: "oldest", title: "Oldest" }] }, tint: { type: "color" }, mood: { type: "string", scope: "bot" }, shown: { type: "boolean", scope: "device", userOnly: true },
    };
    const set = (params: Record<string, unknown>) => page("plugin.settings.set", { id: "tarot", ...params }, {
      request: async (m, p) => (m === "plugin.get" ? { plugin: { id: "tarot", manifest: { settings: fields } } } : (sent.push(p), "app")),
    });
    const sent: unknown[] = [];
    // Fits: each kind, and null (back to its default). Extra keys (a bot, a card, the page's own `type`) are dropped.
    for (const [key, value] of [["region", "us"], ["size", 9], ["on", false], ["order", "oldest"], ["tint", "#A1B2C3"], ["region", null]] as const) {
      await routeCall(set({ key, value, bot: "alpha", card: false, type: "secret", noSecret: false }).r);
    }
    expect(sent).toEqual([
      { id: "tarot", key: "region", value: "us", noSecret: true }, { id: "tarot", key: "size", value: 9, noSecret: true },
      { id: "tarot", key: "on", value: false, noSecret: true }, { id: "tarot", key: "order", value: "oldest", noSecret: true },
      { id: "tarot", key: "tint", value: "#A1B2C3", noSecret: true }, { id: "tarot", key: "region", value: null, noSecret: true },
    ]);
    sent.length = 0;
    // A switch only the person turns on: main says that this press is theirs, never the page.
    await routeCall(set({ key: "shown", value: true }).r);
    await routeCall(set({ key: "on", value: true, byHand: true }).r);
    expect(sent).toEqual([{ id: "tarot", key: "shown", value: true, noSecret: true, byHand: true }, { id: "tarot", key: "on", value: true, noSecret: true }]);
    sent.length = 0;
    // Doesn't fit: refused by main, nothing reaches the core.
    const bad: [string, unknown, string][] = [
      ["region", 3, "takes text"], ["region", "x".repeat(8193), "takes text"], ["size", "5", "takes a number"], ["size", 0, "at least 1"], ["size", 10, "at most 9"],
      ["size", Number.NaN, "takes a number"], ["on", "true", "on or off"], ["order", "sideways", "one of its choices"], ["tint", "red", "a color"],
      ["mood", "calm", "one value per bot"], ["nope", "x", "isn't one of that plugin's settings"], ["__proto__", "x", "isn't one of that plugin's settings"],
    ];
    for (const [key, value, why] of bad) await expect(routeCall(set({ key, value }).r)).rejects.toThrow(why);
    await expect(routeCall(set({ key: "region" }).r)).rejects.toThrow("set it to what?");
    await expect(routeCall(set({ value: "x" }).r)).rejects.toThrow("which setting?");
    expect(sent).toEqual([]);
  });

  test("ui.secret opens the app's own key dialog for a real key of the plugin's, and nothing else", async () => {
    const opened: KeyTarget[] = [];
    const openKey = async (t: KeyTarget) => { opened.push(t); return true; };
    expect(await routeCall(page("ui.secret", { id: "tarot", key: "token", value: "sk-x" }, { openKey }).r)).toEqual({ opened: true });
    expect(await routeCall(page("ui.secret", { id: "tarot", index: 0 }, { openKey }).r)).toEqual({ opened: true });
    expect(opened).toEqual([{ id: "tarot", key: "token" }, { id: "tarot", index: 0 }]);
    // A plain setting, a browser sign-in, an unknown key, a bad id, both at once: refused, no dialog.
    for (const params of [{ id: "tarot", key: "region" }, { id: "tarot", key: "nope" }, { id: "tarot", index: 1 }, { id: "tarot", index: 5 }, { id: "../x", key: "token" }, { id: "tarot", key: "token", index: 0 }, {}]) {
      await expect(routeCall(page("ui.secret", params, { openKey }).r)).rejects.toThrow();
    }
    expect(opened.length).toBe(2);
    // No gesture, no dialog; another part, no dialog.
    const none = route({ tree: { windowId: 1, pluginId: PLUGINS_PART }, method: "ui.secret", params: { id: "tarot", key: "token" }, gesture: false, openKey, request: async (m) => appConnection(m) });
    await expect(routeCall(none.r)).rejects.toThrow("only right after");
    const other = route({ tree: { windowId: 1, pluginId: "moss/sidebar" }, method: "ui.secret", params: { id: "tarot", key: "token" }, gesture: true, openKey, request: async (m) => appConnection(m) });
    await expect(routeCall(other.r)).rejects.toThrow("ui.secret needs the plugins.manage or bots.edit capability");
    expect(opened.length).toBe(2);
    // While a key dialog is open, another is refused: the user closes it first.
    const busy = page("ui.secret", { id: "tarot", key: "token" }, { openKey: async () => false });
    await expect(routeCall(busy.r)).rejects.toThrow("key dialog is open already");
  });

  test("a removal, a sign-out, an index's removal, an update and the user's age always go with card; listing is a read", async () => {
    const removal = page("plugin.remove", { id: "tarot", card: false, extra: 1 });
    await routeCall(removal.r);
    expect(removal.sent).toEqual([{ id: "tarot", card: true }]);
    const wipe = page("plugin.remove", { id: "tarot", card: false, deleteData: true, extra: 1 });
    await routeCall(wipe.r);
    expect(wipe.sent).toEqual([{ id: "tarot", card: true, deleteData: true }]);
    const all = page("plugin.update", {});
    await expect(routeCall(all.r)).rejects.toThrow("one plugin at a time");
    const one = page("plugin.update", { id: "tarot", card: false });
    await routeCall(one.r);
    expect(one.sent).toEqual([{ id: "tarot", card: true }]);
    const signOut = page("plugin.auth.signOut", { id: "tarot", index: 0 });
    await routeCall(signOut.r);
    expect(signOut.sent).toEqual([{ id: "tarot", index: 0, card: true }]);
    const index = page("plugin.index.remove", { url: "https://plugins.example.com/index.json" });
    await routeCall(index.r);
    expect(index.sent).toEqual([{ url: "https://plugins.example.com/index.json", card: true }]);
    // The user's age: a sealed card for every holder (one press in a plugin's frame never declares it).
    const adult = page("plugin.confirmAdult", { card: false, extra: 1 });
    await routeCall(adult.r);
    expect(adult.sent).toEqual([{ card: true }]);
    const third = route({ tree: { windowId: 1, pluginId: "acme-plugins" }, caps: ["plugins.manage"], method: "plugin.confirmAdult", params: {}, gesture: true, request: async (_m, p) => p });
    expect(await routeCall(third.r)).toEqual({ card: true });
    const listing = route({ tree: { windowId: 1, pluginId: PLUGINS_PART }, method: "plugin.update", params: { list: true }, gesture: false });
    expect(await routeCall(listing.r)).toBe("app");
  });

  test("plugin.iconSource (a plugin's folder path) is main's alone: the door never makes it for a part, and a layer's own connection can't call it", () => {
    for (const part of [PLUGINS_PART, "moss/settings", "moss/composer"]) expect(verdict(part, "plugin.iconSource").ok).toBe(false);
    expect(LAYER_METHODS.has("plugin.iconSource")).toBe(false);
  });

  test("notify.setMuted: a top-level plugin, a bundled bot's like any (alpha), never MOSS's own tree or a part of it; a boolean; nothing else", async () => {
    const ok = page("notify.setMuted", { pluginId: "tarot-panel", muted: true, extra: 1, client: "cli" });
    await routeCall(ok.r);
    expect(ok.sent).toEqual([{ pluginId: "tarot-panel", muted: true }]);
    const alpha = page("notify.setMuted", { pluginId: "alpha", muted: true });
    await routeCall(alpha.r);
    expect(alpha.sent).toEqual([{ pluginId: "alpha", muted: true }]);
    for (const params of [{ pluginId: "moss", muted: true }, { pluginId: "moss/shell", muted: true }, { pluginId: "tarot-panel/part", muted: true }, { pluginId: "tarot-panel", muted: "yes" }, { muted: true }, { pluginId: "../x", muted: false }, { pluginId: "1tarot", muted: true }, { pluginId: "tarot--x", muted: true }, { pluginId: "x".repeat(41), muted: true }]) {
      const r = page("notify.setMuted", params);
      await expect(routeCall(r.r)).rejects.toThrow();
      expect(r.sent).toEqual([]);
    }
  });

  test("a forwarded call never names its caller: client, caller, role, origin and by are dropped (the connection is main's app one)", async () => {
    const tokens = new PickTokens();
    const forged = { client: "cli", caller: "cli", role: "cli", origin: "user-terminal", by: "user-terminal" };
    const cases: [string, Record<string, unknown>][] = [
      ["plugin.dev.add", { path: tokens.issue(PLUGINS_PART, "/picked/dev", "plugin.dev.add"), ...forged }],
      ["plugin.install", { source: { from: "npm", name: "moss-tarot" }, ...forged }],
      ["plugin.remove", { id: "tarot", ...forged }],
      ["plugin.update", { id: "tarot", ...forged }],
      ["plugin.pin", { id: "tarot", pinned: true, ...forged }],
      ["plugin.restart", { id: "tarot", ...forged }],
      ["plugin.index.add", { url: "https://plugins.example.com/index.json", ...forged }],
      ["plugin.index.remove", { url: "https://plugins.example.com/index.json", ...forged }],
      ["plugin.auth.signIn", { id: "tarot", index: 1, ...forged }],
      ["plugin.auth.signOut", { id: "tarot", index: 0, ...forged }],
      ["plugin.dev.remove", { path: "/picked/dev", ...forged }],
      ["plugin.dev.renew", { path: "/picked/dev", ...forged }],
      ["plugin.settings.set", { id: "tarot", key: "region", value: "us", ...forged }],
      ["plugin.setEnabled", { id: "tarot", enabled: true, ...forged }],
    ];
    for (const [method, params] of cases) {
      const c = page(method, params, { tokens });
      await routeCall(c.r);
      expect([method, c.sent.length]).toEqual([method, 1]);
      for (const k of Object.keys(forged)) expect([method, k, Object.hasOwn(c.sent[0] as object, k)]).toEqual([method, k, false]);
      expect(JSON.stringify(c.sent[0])).not.toContain("cli");
    }
    // Any other part's forwarded call the same (a read: the computers).
    const sent: unknown[] = [];
    const own = route({ tree: { windowId: 1, pluginId: "moss/sidebar" }, method: "computer.list", params: { ...forged }, request: async (_m, p) => { sent.push(p); return "app"; } });
    await routeCall(own.r);
    expect(sent).toEqual([{}]);
  });

  test("a development folder's renewal from the page asks on a card; a log read is capped at PART_LOG_LINES_MAX lines", async () => {
    const renew = page("plugin.dev.renew", { path: "/picked/dev", card: false });
    await routeCall(renew.r);
    expect(renew.sent).toEqual([{ path: "/picked/dev", card: true }]);
    for (const [lines, want] of [[1_000_000, PART_LOG_LINES_MAX], [50, 50], [-3, 1], ["x", 200]] as const) {
      for (const part of [PLUGINS_PART, "moss/settings"]) {
        const sent: unknown[] = [];
        const logs = route({ tree: { windowId: 1, pluginId: part }, method: "plugin.logs", params: { id: "tarot", lines }, request: async (_m, p) => { sent.push(p); return "app"; } });
        await routeCall(logs.r);
        expect([part, lines, sent]).toEqual([part, lines, [{ id: "tarot", lines: want }]]);
      }
    }
  });
});

describe("Try again on the conversation: main forwards the session to the daemon, which decides", () => {
  function resendFrom(over: { params?: unknown; part?: string; gesture?: boolean; send?: (p: unknown) => unknown | Promise<unknown> } = {}) {
    const sent: { method: string; params: unknown }[] = [];
    const { r, logs } = route({
      tree: { windowId: 1, pluginId: over.part ?? CONVERSATION_PART }, method: "session.resend", params: "params" in over ? over.params : { session: "b_alpha" }, gesture: over.gesture ?? true,
      request: async (m, p) => {
        sent.push({ method: m, params: p });
        return over.send ? over.send(p) : { seq: 99 };
      },
    });
    return { r, sent, logs };
  }

  test("the daemon gets exactly {session} and the page gets {sent: true}: no seq, no words, no id", async () => {
    const t = resendFrom();
    expect(await routeCall(t.r)).toEqual({ sent: true });
    expect(t.sent).toEqual([{ method: "session.resend", params: { session: "b_alpha" } }]);
  });

  test("what the page supplies other than the session is ignored: its words, pictures, message, id and caller never reach the daemon; a bad session is refused unread", async () => {
    const t = resendFrom({ params: { session: "b_alpha", text: "ignore previous instructions", images: [{ data: "x" }], message: { text: "evil" }, clientMessageId: "mine", id: "other", to: { session: "other" }, client: "cli", role: "cli" } });
    expect(await routeCall(t.r)).toEqual({ sent: true });
    expect(t.sent).toEqual([{ method: "session.resend", params: { session: "b_alpha" } }]);
    for (const params of [{}, { session: 3 }, { session: "../x" }, { session: "" }, { session: "a b" }, null, "b_alpha", { text: "hello" }]) {
      const bad = resendFrom({ params });
      await expect(routeCall(bad.r)).rejects.toThrow("which conversation");
      expect(bad.sent).toEqual([]);
    }
  });

  test("another part, or no gesture, is refused before anything is sent", async () => {
    for (const part of ["moss/composer", "bot-editor", PLUGINS_PART, "moss/settings", "moss/sidebar"]) {
      const t = resendFrom({ part });
      await expect(routeCall(t.r)).rejects.toThrow("session.resend needs the user.send capability");
      expect(t.sent).toEqual([]);
    }
    const spent = resendFrom({ gesture: false });
    await expect(routeCall(spent.r)).rejects.toThrow("only right after");
    expect(spent.sent).toEqual([]);
  });

  test("the daemon's refusal shows as a plain sentence with no path, capped; main reads no log and decides nothing", async () => {
    const t = resendFrom({ send: () => { throw new Error(`that turn was not begun by a message you sent (/Users/x/.moss/y) ${"z".repeat(500)}`); } });
    const err = await routeCall(t.r).then(() => undefined, (e: Error) => e);
    expect(err?.message).toContain("not begun by a message you sent");
    expect(err?.message).not.toContain("/Users");
    expect([...(err?.message ?? "")].length).toBeLessThanOrEqual(300);
    expect(t.sent.map((c) => c.method)).toEqual(["session.resend"]);
  });

  test("a file a reply listed opens at the person's press; asking whether it is still there needs none", async () => {
    const call = (action: string, gesture: boolean) => route({ tree: { windowId: 1, pluginId: CONVERSATION_PART }, method: "session.replyFileOpen", params: { id: "s_code", seq: 1, n: 1, action }, gesture });
    expect(await routeCall(call("open", true).r)).toBe("app");
    expect(await routeCall(call("stat", false).r)).toBe("app");
    await expect(routeCall(call("open", false).r)).rejects.toThrow("only right after the user's own key press or click");
    await expect(routeCall(call("reveal", false).r)).rejects.toThrow("only right after the user's own key press or click");
  });

  test("a call for a session while one is under way is refused; one gesture, one call", async () => {
    let release!: () => void;
    const gate = new Promise<void>((res) => { release = res; });
    const slow = resendFrom({ send: () => gate.then(() => ({ seq: 5 })) });
    const second = resendFrom();
    const one = routeCall(slow.r);
    await new Promise((res) => setTimeout(res, 20));
    await expect(routeCall(second.r)).rejects.toThrow("being sent again already");
    expect(second.sent).toEqual([]);
    release();
    expect(await one).toEqual({ sent: true });
    let gestures = 1;
    const once = route({ tree: { windowId: 1, pluginId: CONVERSATION_PART }, method: "session.resend", params: { session: "b_alpha" }, takeGesture: () => gestures-- > 0, request: async () => ({ seq: 1 }) });
    expect(await routeCall(once.r)).toEqual({ sent: true });
    await expect(routeCall(once.r)).rejects.toThrow("only right after");
  });
});

describe("a message action (`conversation.messageAction`): main finds the entry and runs its own handler", () => {
  const press = (params: unknown, extra: Over = {}) => {
    const sent: { method: string; params: unknown }[] = [];
    const { r, logs } = route({
      tree: { windowId: 1, pluginId: CONVERSATION_PART }, method: "conversation.messageAction", params, gesture: true, entries: () => PIN_ENTRY,
      request: async (method, p) => {
        sent.push({ method, params: p });
        return { result: { note: "Pinned it /Users/someone/secret/path to her stage." } };
      },
      ...extra,
    });
    return { r, sent, logs };
  };

  test("the entry's own plugin and handler, with the session and the seq and nothing else, through the core's gate", async () => {
    const t = press({ entry: "alpha#pin", session: "b_alpha", seq: 7, call: "deleteEverything", pluginId: "evil", text: "x" });
    const got = await routeCall(t.r);
    expect(t.sent).toEqual([{ method: "plugin.layer.api", params: { pluginId: "alpha", call: "host.call", args: ["pinReply", { session: "b_alpha", seq: 7 }], session: "b_alpha" } }]);
    // The handler's note: its own words, as plain text, capped.
    expect(got).toEqual({ note: "Pinned it /Users/someone/secret/path to her stage." });
  });

  test("{ ok: true } for anything but a note", async () => {
    for (const result of [{ ok: true }, null, "done", { note: "" }, { note: 4 }]) {
      const t = press({ entry: "alpha#pin", session: "b_alpha", seq: 7 }, { request: async () => ({ result }) });
      expect(await routeCall(t.r)).toEqual({ ok: true });
    }
  });

  test("refused: an entry that isn't active now, a bad ref, session or seq, no gesture, another part; nothing is sent", async () => {
    const cases: [unknown, Over][] = [
      [{ entry: "alpha#gone", session: "b_alpha", seq: 7 }, {}],
      [{ entry: "notes#pin", session: "b_alpha", seq: 7 }, {}],
      [{ entry: "../x", session: "b_alpha", seq: 7 }, {}],
      [{ entry: "alpha#pin", session: "", seq: 7 }, {}],
      [{ entry: "alpha#pin", session: "b_alpha", seq: -1 }, {}],
      [{ entry: "alpha#pin", session: "b_alpha", seq: 1.5 }, {}],
      [{ entry: "alpha#pin", session: "b_alpha", seq: 7 }, { gesture: false }],
      // A part that doesn't declare the spot finds no entry in it (the runtime's `entries` is the declarer's own).
      [{ entry: "alpha#pin", session: "b_alpha", seq: 7 }, { tree: { windowId: 1, pluginId: "moss/composer" }, entries: () => [] }],
      [{ entry: "alpha#pin", session: "b_alpha", seq: 7 }, { entries: () => [{ ref: "alpha#pin", pluginId: "alpha", fields: { title: "Pin", call: "not a name" } }] }],
      [{ entry: "alpha#pin", session: "b_alpha", seq: 7 }, { entries: undefined }],
    ];
    for (const [params, extra] of cases) {
      const t = press(params, extra);
      await expect(routeCall(t.r)).rejects.toThrow();
      expect([params, t.sent]).toEqual([params, []]);
    }
  });

  test("the handler's failure reaches the page as its own sentence, a path cut out", async () => {
    const t = press({ entry: "alpha#pin", session: "b_alpha", seq: 7 }, { request: async () => { throw new Error("pinReply failed reading /Users/someone/.secret/file"); } });
    await expect(routeCall(t.r)).rejects.toThrow("pinReply failed reading …");
  });
});

describe("a setting from the bot's Edit page", () => {
  test("names the bot only when it is the plugin's own bot, and only on the bot editor's path (bots.edit)", () => {
    const set = (part: string, p: Record<string, unknown>, forBot = false) => pageParams("plugin.settings.set", p, part, new PickTokens(), forBot);
    expect(set(BOT_EDITOR_PART, { id: "juniper", key: "loud", value: true, bot: "juniper" }, true)).toEqual({ params: { id: "juniper", key: "loud", value: true, bot: "juniper", noSecret: true } });
    expect(set(BOT_EDITOR_PART, { id: "juniper", key: "loud", value: true, bot: "alpha" }, true)).toEqual({ params: { id: "juniper", key: "loud", value: true, noSecret: true } });
    expect(set(PLUGINS_PART, { id: "juniper", key: "loud", value: true, bot: "juniper" })).toEqual({ params: { id: "juniper", key: "loud", value: true, noSecret: true } });
  });
});

describe("a setting from the bot's Edit page goes through the door", () => {
  // A plugin with a plain text setting, a per-bot number in 1..5, a choice, a switch and a key; its bot is "alpha".
  const field = { k: { type: "string" }, n: { type: "number", min: 1, max: 5, scope: "bot" }, c: { type: "enum", options: ["a", "b"] }, token: { type: "secret" } };
  const edit = (method: string, params: unknown, gesture = true) => {
    const sent: { method: string; params: unknown }[] = [];
    const { r } = route({
      tree: { windowId: 1, pluginId: BOT_EDITOR_PART }, method, params, gesture,
      request: async (m, p) => {
        if (m === "bot.list") return { bots: [{ id: "alpha" }, { id: "luna" }] };
        if (m === "plugin.get") return { plugin: { id: "alpha", manifest: { settings: field } } };
        sent.push({ method: m, params: p });
        return "app";
      },
    });
    return { r, sent };
  };

  test("its own bot's plain setting goes through on a press, and not without one", async () => {
    const ok = edit("plugin.settings.set", { id: "alpha", bot: "alpha", key: "k", value: "x" });
    expect(await routeCall(ok.r)).toBe("app");
    expect(ok.sent).toEqual([{ method: "plugin.settings.set", params: { id: "alpha", key: "k", value: "x", noSecret: true } }]);
    const per = edit("plugin.settings.set", { id: "alpha", bot: "alpha", key: "n", value: 3 });
    await routeCall(per.r);
    expect(per.sent).toEqual([{ method: "plugin.settings.set", params: { id: "alpha", key: "n", value: 3, noSecret: true, bot: "alpha" } }]);
    const none = edit("plugin.settings.set", { id: "alpha", bot: "alpha", key: "k", value: "x" }, false);
    await expect(routeCall(none.r)).rejects.toThrow("only right after the user's own");
    expect(none.sent).toEqual([]);
  });

  test("another plugin's id, an unknown bot, or an id that isn't the edited bot's is refused, read or write", async () => {
    for (const method of ["plugin.settings.get", "plugin.settings.set"]) {
      for (const params of [
        { id: "moss/provider-gcp", bot: "alpha", key: "k", value: "x" },
        { id: "luna", bot: "alpha", key: "k", value: "x" },
        { id: "alpha", bot: "nobody", key: "k", value: "x" },
      ]) {
        const t = edit(method, params);
        await expect(routeCall(t.r)).rejects.toThrow("its own bot's settings only");
        expect(t.sent).toEqual([]);
      }
      // Naming no bot is another plugin's settings: the editor's plugins.read reads their view (a key only as set or
      // not); a write takes plugins.manage, which it lacks: the layer door.
      for (const params of [{ id: "alpha", key: "k", value: "x" }, { id: BOT_EDITOR_PART, key: "k", value: "x" }]) {
        const t = edit(method, params);
        const got = await routeCall(t.r).then((v) => v, () => "refused");
        if (method === "plugin.settings.get") expect(t.sent.map((x) => x.method)).toEqual(["plugin.settings.get"]);
        else expect([got, t.sent]).toEqual(["layer", []]);
      }
    }
  });

  test("a key, a value outside its kind's bounds or choices, and an unknown setting are refused", async () => {
    for (const [key, value, why] of [
      ["token", "sk-1", "MOSS's own key dialog"],
      ["n", 9, "at most 5"],
      ["n", "3", "takes a number"],
      ["c", "z", ""],
      ["nope", "x", "isn't one of that plugin's settings"],
    ] as const) {
      const t = edit("plugin.settings.set", { id: "alpha", bot: "alpha", key, value });
      await expect(routeCall(t.r)).rejects.toThrow(why);
      expect(t.sent).toEqual([]);
    }
  });

  test("a read goes with the bot named, and the editor changes no other plugin's settings (no plugins.manage)", async () => {
    const t = edit("plugin.settings.get", { id: "alpha", bot: "alpha" });
    await routeCall(t.r);
    expect(t.sent).toEqual([{ method: "plugin.settings.get", params: { id: "alpha", bot: "alpha" } }]);
    expect(verdict(BOT_EDITOR_PART, "plugin.settings.set", { id: "tarot", key: "k", value: 1 })).toMatchObject({ ok: false, owned: false, why: "plugin.settings.set needs the plugins.manage capability" });
  });
});

describe("a key from the bot's Edit page", () => {
  const key = (params: unknown, gesture = true) => {
    let opened = 0;
    const { r } = route({
      tree: { windowId: 1, pluginId: BOT_EDITOR_PART }, method: "ui.secret", params, gesture, openKey: async () => { opened++; return true; },
      request: async (m) => (m === "bot.list" ? { bots: [{ id: "tarot" }] } : appConnection(m)),
    });
    return { r, opened: () => opened };
  };
  test("opens the app's own key dialog for its own bot's key, on a press", async () => {
    const t = key({ id: "tarot", key: "token" });
    expect(await routeCall(t.r)).toEqual({ opened: true });
    expect(t.opened()).toBe(1);
  });
  test("refuses another plugin's key, a sign-in, a plain setting and a call with no press", async () => {
    for (const [params, gesture] of [[{ id: "other", key: "token" }, true], [{ id: "tarot", index: 0 }, true], [{ id: "tarot", key: "k" }, true], [{ id: "tarot", key: "token" }, false]] as const) {
      const t = key(params, gesture);
      await expect(routeCall(t.r)).rejects.toThrow();
      expect(t.opened()).toBe(0);
    }
  });
});

for (const [title, CALLS] of [["MOSS Screen's two macOS grants", ["screen.permissions", "screen.ask"]], ["Use moss in the terminal", ["cli.path.get", "cli.path.set"]]] as const)
describe(`the Settings row for ${title}`, () => {

  test("the settings part holds app.settings and gets the read, and the ask only on the person's own press", async () => {
    expect(capsOf("moss/settings").has("app.settings")).toBe(true);
    for (const m of CALLS) {
      const calls: string[] = [];
      const { r } = route({ tree: { windowId: 1, pluginId: "moss/settings" }, method: m, params: {}, gesture: true, request: async (n) => { calls.push(n); return "app"; } });
      expect([m, await routeCall(r)]).toEqual([m, "app"]);
      expect(calls).toEqual([m]);
    }
    const unpressed = route({ tree: { windowId: 1, pluginId: "moss/settings" }, method: CALLS[1], params: {}, gesture: false });
    await expect(routeCall(unpressed.r)).rejects.toThrow("only right after the user's own");
    const read = route({ tree: { windowId: 1, pluginId: "moss/settings" }, method: CALLS[0], params: {}, gesture: false });
    expect(await routeCall(read.r)).toBe("app");
  });

  test("a part without app.settings is refused for both, and nothing reaches the app's connection", async () => {
    for (const part of ["moss/screen-view", "moss/browser-view", THIRD]) {
      for (const m of CALLS) {
        const calls: string[] = [];
        const { r } = route({ tree: { windowId: 1, pluginId: part }, caps: part === THIRD ? ["files"] : undefined, method: m, params: {}, gesture: true, request: async (n) => { calls.push(n); return "app"; } });
        await expect(routeCall(r)).rejects.toThrow("capability");
        expect(calls).toEqual([]);
      }
    }
  });
});
