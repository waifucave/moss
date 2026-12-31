// The rows plugins add to `ListAgents` and `ListSessions`, and the messages `SendMessage` hands them (`plugin-contacts.ts`), over a made-up plugin's entries.
import { describe, expect, test } from "bun:test";
import { listedSessionsText } from "../../agents/bridge/tools";
import { ContractError } from "../../contracts/common";
import { CONTACT_SEND_MS, contactRowsText, PluginContacts } from "../plugin-contacts";
import type { ServedSession } from "../plugin-serves";

const SESSIONS: Record<string, ServedSession> = {
  b_alpha: { id: "b_alpha", kind: "bot", bot: "alpha" }, c_work: { id: "c_work", kind: "coding", backend: "claude-code" }, c_off: { id: "c_off", kind: "coding", backend: "codex", off: ["letters"] },
};

function world(o: { manifests?: Record<string, Record<string, unknown>>; away?: string[]; answers?: Record<string, unknown>; states?: Record<string, string> } = {}) {
  const manifests = o.manifests ?? { letters: { place: "home" } }, calls: { plugin: string; method: string; args: unknown; session: string }[] = [], limits: number[] = [];
  const contacts = new PluginContacts({
    registry: () => ({
      entries: (point: string) => (point !== "session.contacts" ? [] : Object.keys(manifests).map((id) => ({ point, pluginId: id, ref: "x", state: o.states?.[id] ?? "active", value: { id: "pals", handler: "contacts" } }))) as never,
      get: (id: string) => (manifests[id] === undefined ? undefined : { id, name: id === "letters" ? { en: "Letters", ja: "手紙" } : id, manifest: manifests[id] }) as never,
    }),
    session: (id) => SESSIONS[id], attachedElsewhere: (id) => o.away?.includes(id) === true,
    call: async (e, method, args, { session, timeoutMs }) => {
      limits.push(timeoutMs);
      calls.push({ plugin: e.plugin, method, args, session });
      const a = o.answers?.[method === "list" ? e.plugin : "send"];
      if (a instanceof Error) throw a;
      return a;
    },
  });
  return { contacts, calls, limits };
}

describe("a plugin's contacts", () => {
  test("each row has the plugin's id before its address and the plugin's name; what isn't a row is left out, and its words stay on one line", async () => {
    const { contacts, calls } = world({ answers: { letters: [{ address: "pen-pal", name: "Pen\npal", status: "writing", about: "x".repeat(500) }, { address: "two words" }, { address: "pen-pal" }, { name: "none" }, 5, { address: "wren" }] } });
    const r = await contacts.list("b_alpha");
    expect(r.rows).toEqual([{ to: "letters:pen-pal", plugin: "Letters", name: "Pen pal", status: "writing", about: "x".repeat(200) }, { to: "letters:wren", plugin: "Letters" }]);
    expect(calls).toEqual([{ plugin: "letters", method: "list", args: { session: { id: "b_alpha", kind: "bot", bot: "alpha" } }, session: "b_alpha" }]);
    expect(contactRowsText(r).split("\n")).toHaveLength(3);
  });

  test("only a session that has the plugin from its own environment has them", async () => {
    const rows = async (o: Parameters<typeof world>[0], id: string) => (await world({ ...o, answers: { letters: [{ address: "wren" }] } }).contacts.list(id)).rows.length;
    expect(await rows({}, "c_work")).toBe(1);
    expect(await rows({}, "c_off")).toBe(0);
    expect(await rows({}, "c_elsewhere")).toBe(0);
    expect(await rows({ states: { letters: "off" } }, "c_work")).toBe(0);
    expect(await rows({ manifests: { letters: { scope: "bots" } } }, "c_work")).toBe(0);
    expect(await rows({ manifests: { letters: { scope: "bots" } } }, "b_alpha")).toBe(1);
    expect(await rows({ manifests: { letters: { onlyBackends: ["codex"] } } }, "c_work")).toBe(0);
    // Attached elsewhere: a plugin used at home only goes on, any other follows the attachment and isn't in use here.
    expect(await rows({ away: ["c_work"] }, "c_work")).toBe(1);
    expect(await rows({ away: ["c_work"], manifests: { letters: {} } }, "c_work")).toBe(0);
  });

  test("a plugin that fails is said by its name, and the others' rows stand", async () => {
    const r = await world({ manifests: { letters: {}, post: {} }, answers: { letters: new Error("down"), post: [{ address: "a" }] } }).contacts.list("c_work");
    expect(r).toEqual({ rows: [{ to: "post:a", plugin: "post" }], silent: ["Letters"] });
    expect(contactRowsText(r)).toContain("Letters didn't answer");
  });

  test("an address is the plugin's that is before the colon; anything else is a bot's or a session's", () => {
    const { contacts } = world();
    expect(contacts.named("c_work", " letters:pen-pal ")).toEqual({ to: "letters:pen-pal", address: "pen-pal", plugin: "letters", name: "Letters" });
    for (const to of ["pen-pal", "letters", "letters:", "other:pen-pal", ":x", "letters:pen pal", "c_work"]) expect(contacts.named("c_work", to)).toBeUndefined();
    expect(contacts.named("c_off", "letters:pen-pal")).toBeUndefined();
  });

  test("a message goes to the plugin with the session's id; the sender hears that it went, why it didn't, or that nobody knows", async () => {
    const sent = async (answer: unknown) => { const w = world({ answers: { send: answer } }); return { r: await w.contacts.send("c_work", "letters:pen-pal", "Hello", "a greeting"), calls: w.calls }; };
    const { r, calls } = await sent(undefined);
    expect(r).toEqual({ said: "Sent to letters:pen-pal through Letters. An answer, if any, comes to you as a message of its own." });
    expect(calls).toEqual([{ plugin: "letters", method: "send", session: "c_work", args: { session: { id: "c_work", kind: "coding" }, address: "pen-pal", text: "Hello", summary: "a greeting", id: expect.any(String) } }]);
    expect((await sent({ said: "posted" })).r).toMatchObject({ said: expect.stringContaining('It says: "posted".') });
    expect((await sent({ refused: "moved away" })).r).toEqual({ refused: 'Letters didn\'t take the message for letters:pen-pal: "moved away".' });
    expect((await sent(new ContractError("timeout", "late"))).r).toMatchObject({ refused: expect.stringContaining("may have taken the message") });
    expect((await sent(new ContractError("plugin_stopped", "it is off"))).r).toEqual({ refused: "The message wasn't sent: Letters couldn't take it (it is off)." });
    expect((await sent("yes")).r).toMatchObject({ refused: expect.stringContaining("nothing MOSS can read") });
  });

  test("one that is in a long turn has two minutes to take a message, and a list still comes within seconds", async () => {
    const w = world({ answers: { letters: [] } });
    await w.contacts.send("c_work", "letters:pen-pal", "Hello");
    await w.contacts.list("c_work");
    expect([CONTACT_SEND_MS, ...w.limits]).toEqual([120_000, 120_000, 4_000]);
  });

  test("ListSessions shows them after MOSS's own sessions, and alone where there are none", () => {
    const contacts = [{ to: "letters:wren", plugin: "Letters" }], session = { id: "s_other", kind: "coding", status: "idle" } as never;
    expect(listedSessionsText({ sessions: [session], contacts }).split("\n").map((l) => l.slice(0, 14))).toEqual(["- s_other · co", "Through plugin", "- letters:wren"]);
    expect(listedSessionsText({ sessions: [], contacts })).toStartWith("Through plugins");
    expect(listedSessionsText({ sessions: [] })).toBe("No other session is open that you may message.");
  });
});
