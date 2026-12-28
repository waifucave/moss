// What can start a routine a person makes by hand (`routine.starts`), and `routine.create` with one: the fields and words of the plugins' own manifests, the
// plugin's word on whether it can work, and a schedule as before.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SESSIONS_METHODS as M, type Caller, type RoutineStart, type RoutineView } from "@waifucave/moss-protocol";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import calendar from "../../../../../plugins/moss/plugins/mac-calendar/moss.json";
import google from "../../../../../plugins/moss/plugins/google/moss.json";
import page from "../../../../../plugins/moss/plugins/trigger-page/moss.json";
import slack from "../../../../../plugins/moss/plugins/slack/moss.json";
import { triggersToStart } from "../../plugin-host/trigger-services";
import { RoutineEngine, routineFilePath, WEBHOOKS_UNAVAILABLE } from "../engine";
import { routineMethods } from "../rpc";

const ends: (() => void)[] = [];
afterEach(() => { for (const end of ends.splice(0).reverse()) end(); });

/** The bundled plugins that add a trigger, each on or off, as the registry lists them. */
const BUNDLED = { "moss/slack": slack, "moss/google": google, "moss/mac-calendar": calendar, "moss/trigger-page": page } as const;
type Id = keyof typeof BUNDLED;
/** `waits`: the servers that wait for the person's sign-in, as "plugin server". */
function registry(on: Id[], waits: string[] = [], os = "darwin") {
  const list = (Object.keys(BUNDLED) as Id[]).map((id) => ({ id, name: BUNDLED[id].name, manifest: BUNDLED[id], enabled: on.includes(id), state: on.includes(id) ? "running" : "off" }));
  const active = (["schedule", "webhook"] as const).map((type) => ({ pluginId: `moss/trigger-${type}`, state: "active", value: { type, title: type } as object })).concat(on.map((id) => ({ pluginId: id, state: "active", value: BUNDLED[id].contributes.triggers[0]! })));
  return triggersToStart({ list: () => list, get: (id: string) => list.find((r) => r.id === id), entries: () => active } as never, (plugin, server) => waits.includes(`${plugin} ${server}`), os);
}

async function world(o: { on?: Id[]; waits?: string[]; os?: string; webhooks?: boolean; extra?: ReturnType<typeof registry> } = {}) {
  const home = mkdtempSync(join(tmpdir(), "moss-starts-")), asked: unknown[] = [], armed: unknown[] = [];
  const starts = (): ReturnType<typeof registry> => [...registry(o.on ?? (Object.keys(BUNDLED) as Id[]), o.waits, o.os), ...(o.extra ?? [])];
  const engine = new RoutineEngine({
    home, computer: "Studio", clock: new FakeClock(), computerLevel: () => "ask-risky", watchFiles: false, userTimeZone: () => "UTC", secrets: new MemorySecretStore(), webhooksAvailable: () => o.webhooks !== false,
    registerWebhook: async (id) => `https://hooks.example.com/${id}`,
    bots: { has: (id: string) => id === "alpha", runSideThread: async () => { throw new Error("nothing runs here"); } },
    pluginTriggers: {
      arm: async (type, _r, fields) => { armed.push([type, fields]); }, disarm: async () => {}, starts,
      // (One whose plugin is on: a bot's too.)
      offered: () => starts().filter((s) => s.connect === undefined || (o.waits ?? []).length > 0) as never,
      check: async (type, fields) => {
        asked.push([type, fields]);
        if (fields["every"] === "1m") throw new Error("MOSS looks every 10 minutes at the closest");
        return fields["in"] === "Ben Sample" ? { fields: { ...fields, in: "U0BEN000002", names: { U0BEN000002: "Ben Sample" } } } : {};
      },
    },
  });
  await engine.start();
  ends.push(() => { engine.stop(); rmSync(home, { recursive: true, force: true }); });
  const methods = routineMethods({ routines: engine, phoneMay: () => true });
  const call = async <T>(m: { name: string }, params: unknown, caller: Caller = { kind: "user", client: "app" }) => await methods[m.name]!(params as never, { caller } as never) as T;
  const files = (): string[] => { try { return readdirSync(dirname(routineFilePath(home, "alpha", "x"))); } catch { return []; } };
  return {
    asked, armed, files, engine, text: (name: string) => readFileSync(routineFilePath(home, "alpha", name), "utf8"),
    starts: async () => (await call<{ computer: string; starts: RoutineStart[] }>(M.routineStarts, { bot: "alpha" })).starts, call,
    make: async (start: Record<string, unknown>, more: Record<string, unknown> = {}) => (await call<{ routine: RoutineView }>(M.routineCreate, { bot: "alpha", name: "Mail", instructions: "Tell me.", ...start, ...more })).routine,
  };
}
const trigger = (type: string, fields: Record<string, string> = {}) => ({ trigger: { type, fields } });

describe("what can start a routine here", () => {
  test("each plugin's trigger with its fields and words, and a call of its own web address; a time isn't among them", async () => {
    const w = await world(), answer = await w.call(M.routineStarts, { bot: "alpha" });
    expect(M.routineStarts.result.parse(answer)).toEqual(answer as never);
    expect((answer as { computer: string }).computer).toBe("Studio");
    const starts = await w.starts();
    expect(starts.map((s) => [s.type, s.title, s.form.map((f) => f.key)])).toEqual([
      ["slack", "When a Slack message comes", ["in", "from", "words", "every"]], ["gmail", "When a mail comes in Gmail", ["from", "subject", "label", "every"]],
      ["calendar", "Before an appointment in Calendar", ["before", "words", "calendar"]], ["page", "When a web page changes", ["url", "part", "every", "browser"]], ["webhook", "Web address", []],
    ]);
    expect(starts.find((s) => s.type === "page")!.form[0]).toEqual({ key: "url", title: "Page", required: true, example: "https://example.com/tickets", max: 2000 });
    // The bot's sign-in is a switch; an app that doesn't know `only` still says what to write.
    expect(starts.flatMap((s) => s.form).filter((f) => f.only !== undefined)).toEqual([{ key: "browser", title: "Use the bot’s sign-in", example: "bot", max: 3, only: "bot" }]);
    expect([starts.filter((s) => s.connect !== undefined), w.asked]).toEqual([[], []]);
  });

  test("a service that is off, or waits for its sign-in, comes last with what is to be connected", async () => {
    const off = await world({ on: ["moss/trigger-page"] });
    expect((await off.starts()).map((s) => [s.type, s.connect])).toEqual([
      ["page", undefined], ["webhook", undefined], ["gmail", { plugin: "moss/google", name: "Google" }], ["slack", { plugin: "moss/slack", name: "Slack" }], ["calendar", { plugin: "moss/mac-calendar", name: "Apple Calendar", card: true }],
    ]);
    // Gmail's own server alone counts for a mail.
    const waits = await world({ waits: ["moss/slack slack", "moss/google google-drive"] });
    expect((await waits.starts()).filter((s) => s.connect !== undefined).map((s) => s.connect)).toEqual([{ plugin: "moss/slack", name: "Slack" }]);
  });

  test("the Mac's own apps aren't named on another system, nor a web address where none can call", async () => {
    const w = await world({ on: ["moss/trigger-page"], os: "linux", webhooks: false });
    expect((await w.starts()).map((s) => s.type)).toEqual(["page", "gmail", "slack"]);
  });

  test("one that needs a field the form can't show isn't offered in it", async () => {
    const w = await world({ on: [], os: "linux", webhooks: false, extra: [{ type: "count", title: "At a number", fields: { type: "object", required: ["n"], properties: { n: { type: "number" } } } }] });
    expect((await w.starts()).map((s) => s.type)).toEqual(["gmail", "slack"]);
  });
});

describe("a routine made by hand", () => {
  test("each kind is written and armed with what was filled in", async () => {
    const w = await world(), made: [string, Record<string, string>][] = [["slack", { in: "#general" }], ["gmail", { from: "anna@example.com" }], ["calendar", {}], ["page", { url: "https://example.com/" }]];
    for (const [type, fields] of made) {
      const r = await w.make(trigger(type, { ...fields, every: " " }), { name: `By ${type}` });
      expect([r.state, r.triggers.map((t) => t.type), r.thread]).toEqual(["active", [type], "fork"]);
      expect(w.engine.file(r.id)?.byItself).toBeUndefined();
    }
    expect([w.asked, w.armed]).toEqual([made, made]);
  });

  test("a name the plugin knows by an id is kept as the id", async () => {
    const w = await world();
    await w.make(trigger("slack", { in: "Ben Sample" }));
    expect(w.text("mail")).toContain('  - {"type":"slack","in":"U0BEN000002","names":{"U0BEN000002":"Ben Sample"}}\n');
  });

  test("one a call starts has its web address at once", async () => {
    const w = await world(), r = await w.make(trigger("webhook"));
    expect(await w.call(M.routineGet, { bot: "alpha", id: r.id })).toMatchObject({ webhook: { url: `https://hooks.example.com/${r.id}` } });
    expect(w.asked).toEqual([]);
  });

  test("a schedule alone is taken as before", async () => {
    const w = await world(), r = await w.make({ schedule: "0 9 * * *" });
    expect(r.triggers).toEqual([{ type: "schedule", summary: "0 9 * * *" }]);
  });

  test("the plugin's no is the refusal's words, and nothing is written", async () => {
    const w = await world();
    await expect(w.make(trigger("gmail", { every: "1m" }))).rejects.toThrow("MOSS looks every 10 minutes at the closest");
    expect(w.files()).toEqual([]);
  });

  test("refused without asking a plugin: two starts or none, one that isn't here, one that isn't connected, a name that is taken", async () => {
    const w = await world({ on: ["moss/slack"], webhooks: false });
    await expect(w.make({ schedule: "every 1h", ...trigger("slack") })).rejects.toThrow("one start");
    await expect(w.make({})).rejects.toThrow("one start");
    await expect(w.make(trigger("parcel"))).rejects.toThrow('nothing on this environment starts a routine by "parcel"');
    await expect(w.make(trigger("gmail"))).rejects.toThrow("Google has to be connected first");
    await expect(w.make(trigger("webhook"))).rejects.toThrow(WEBHOOKS_UNAVAILABLE);
    expect([w.files(), w.asked]).toEqual([[], []]);
    await w.make({ schedule: "every 1h" });
    await expect(w.make(trigger("slack"))).rejects.toThrow("has a routine named Mail already");
    expect(w.asked).toEqual([]);
  });

  test("the list of what can start one is read by whoever reads the routines; one is made by the window and the paired phone alone", async () => {
    expect([M.routineStarts.roles, M.routineStarts.capability]).toEqual([M.routineList.roles, M.routineList.capability]);
    const w = await world();
    expect((await w.call<{ starts: unknown[] }>(M.routineStarts, { bot: "alpha" }, { kind: "user", client: "ios", device: "phone" })).starts).toHaveLength(5);
    await expect(w.make(trigger("slack"))).resolves.toMatchObject({ name: "Mail" });
    await expect(w.call(M.routineCreate, { bot: "alpha", name: "More", instructions: "Tell me.", ...trigger("slack") }, { kind: "user", client: "cli" })).rejects.toThrow();
  });
});
