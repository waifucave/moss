// D-M3 on the bot side: the `Routine` tool writes a file the engine runs in a side thread whose report reaches the
// bot's conversation as a notification it writes up; the routine methods; webhooks through the ingress; sessions'
// ends reach lane J.
import { timeWords } from "../../clock/time-words";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MOSS_ERR, RoutineNotificationEvent, SESSIONS_METHODS as M, type Caller } from "@waifucave/moss-protocol";
import { projectRecords } from "../../sessions/wire";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakePluginHost } from "../../contracts/fakes/plugin-host";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { MethodError } from "../../bots/rpc";
import { ALPHA_FOLDER, boot, pluginFromFolder, removeTemps, tempDir } from "../../bots/tests/fixtures";
import { routineFilePath } from "../engine";

afterEach(() => removeTemps());

const theUser: Caller = { kind: "user", client: "app" };

async function side(opts: { clock?: FakeClock; levelOf?: (c: string) => "ask-risky" | "ask" | "automatic" | undefined } = {}) {
  const clock = opts.clock ?? new FakeClock({ start: Date.parse("2026-11-06T07:59:00Z") });
  const secrets = new MemorySecretStore();
  const b = await boot({
    home: tempDir(), plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs, clock,
    routines: { secrets, userTimeZone: () => "Europe/London", watchFiles: false, computers: () => [{ name: "Studio", level: "ask-risky" }, { name: "Box", level: "ask" }] },
    ...(opts.levelOf === undefined ? {} : { levelOf: opts.levelOf }),
  });
  const routine = () => b.side.tools("b_alpha").find((t) => t.name === "Routine")!;
  return { b, clock, secrets, routine };
}

describe("the Routine tool and the engine on the bot side", () => {
  test("a routine the bot writes runs on its schedule in a side thread, and its report reaches the bot as a notification it writes up", async () => {
    const { b, clock, routine } = await side();
    const r = await routine().run({ name: "Morning brief", instructions: "Summarize the overnight issues.", schedule: "0 8 * * *" });
    expect(r.isError).toBe(false);
    expect(r.text).toMatch(/^Created the routine r_[a-z0-9]+ in home\/Studio\/\.moss\/routines\/alpha\/morning-brief\.md, run by Studio\./);
    const file = routineFilePath(b.home, "alpha", "morning-brief");
    expect(readFileSync(file, "utf8")).toContain("schedule: \"0 8 * * *\"");
    const [view] = b.side.routines!.list("alpha");
    expect(view).toMatchObject({ name: "Morning brief", state: "active", nextRunAt: Date.parse("2026-11-06T08:00:00Z") });
    clock.advance(60_000);
    await flush();
    const thread = b.host.list({ kind: "side-thread" })[0]!;
    expect(thread).toMatchObject({ bot: "alpha", routine: view!.id, title: "Morning brief" });
    const ctx = b.drivers.made.find((m) => m.ctx.sessionId === thread.id)!.ctx;
    expect(ctx.level).toBe("ask-risky");
    b.drivers.for(thread.id).end({ text: "REPORT: Two new issues, nothing urgent." });
    await flush();
    const posted = b.host.history("b_alpha").filter((r) => r.type === "input" && r.input.from === "routine");
    expect(posted.map((r) => (r.type === "input" && r.input.from === "routine" ? r.input.text : ""))).toEqual(["Two new issues, nothing urgent."]);
    expect(posted.map((r) => (r.type === "input" && r.input.from === "routine" ? r.input.notify : undefined))).toEqual([true]);
    // The bot took a turn on it (its write-up), and no raw result is drawn in the conversation.
    expect(b.drivers.for("b_alpha").turns.at(-1)).toMatchObject({ origin: "routine", input: { from: "routine", name: "Morning brief" } });
    expect(projectRecords(b.host.history("b_alpha"), { kind: "bot" }).filter((e) => e.type === "routine_result")).toEqual([]);
    b.drivers.for("b_alpha").end({ text: "Two new issues, nothing urgent." });
    await flush();
    expect(b.side.routines!.runs(view!.id).runs[0]).toMatchObject({ outcome: "done", summary: "Two new issues, nothing urgent." });
    await b.shutdown();
  });

  test("a routine made from inside a run at a lower level gets at most that level; one made from the bot's own conversation goes by its environment's", async () => {
    const { b, clock, routine } = await side();
    const made = async (tool: ReturnType<typeof routine>, name: string, more: Record<string, unknown> = {}) => {
      const r = await tool.run({ name, instructions: "Look at the plants.", schedule: "0 9 * * *", ...more });
      expect([name, r.isError]).toEqual([name, false]);
      const v = b.side.routines!.list("alpha").find((x) => x.name === name)!;
      return [v.level, v.state, /level: (\S+)/.exec(readFileSync(routineFilePath(b.home, "alpha", name.toLowerCase()), "utf8"))?.[1]];
    };
    // Studio is at ask for risky actions. From the conversation: as the environment has it, and a wider one waits for the person's yes.
    expect(await made(routine(), "Plain")).toEqual(["ask-risky", "active", undefined]);
    expect(await made(routine(), "Wider", { level: "automatic" })).toEqual(["ask-risky", "waiting-for-ok", "automatic"]);
    expect(await made(routine(), "Careful", { level: "ask", schedule: "0 8 * * *" })).toEqual(["ask", "active", "ask"]);
    clock.advance(60_000);
    await flush();
    // Inside the run of the careful one.
    const run = b.host.list({ kind: "side-thread" }).find((t) => t.title === "Careful")!;
    const inside = b.side.tools(run.id).find((t) => t.name === "Routine")!;
    expect(await made(inside, "Child")).toEqual(["ask", "active", "ask"]);
    expect(await made(inside, "Bolder", { level: "automatic" })).toEqual(["ask", "active", "ask"]);
    expect(await made(inside, "Reader", { level: "read-only" })).toEqual(["read-only", "active", "read-only"]);
    await b.shutdown();
  });

  test("a bot lists, reads, changes, pauses and removes its own routines, with when each runs next and how the last run ended", async () => {
    const { b, clock, routine } = await side();
    const call = (input: Record<string, unknown>) => routine().run(input);
    expect((await call({ do: "list" })).text).toBe("You have no routine on this environment.\n(Any on another environment is a file there: home/Box/.moss/routines/alpha/)");
    const made = await call({ do: "create", name: "Brief", instructions: "Look at the issues.", schedule: "0 8 * * *" });
    const id = /r_[a-z0-9]+/.exec(made.text)![0], first = timeWords(Date.parse("2026-11-06T08:00:00Z")), second = timeWords(Date.parse("2026-11-07T08:00:00Z"));
    expect(made.text).toContain(`It runs next at ${first}.`);
    expect((await call({ do: "list" })).text).toContain(`- ${id} · "Brief" · on Studio · `);
    expect((await call({ do: "list" })).text).toContain(` · active · level ask-risky · knows the chat · next ${first}\n`);
    clock.advance(60_000);
    await flush();
    const going = (await call({ do: "read", id })).text;
    for (const said of [" · running now · ", "Its first run is going on now."]) expect(going).toContain(said);
    b.drivers.for(b.host.list({ kind: "side-thread" })[0]!.id).end({ text: "REPORT: Two new issues." });
    await flush();
    const read = await call({ do: "read", id });
    expect(read.text).toContain(` · next ${second} · last ${first}, `);
    expect(read.text).toContain("What each run is told:\nLook at the issues.");
    expect(read.text).toContain(`Its runs, the latest first:\n- ${first} · completed · session `);
    // The report's turn is the bot's own; the person asked for this one, so it changes on their word.
    expect((await call({ do: "change", id, name: "Morning", instructions: "Look at the mail." })).text).toContain("so it is theirs to change");
    b.drivers.for("b_alpha").end({ text: "Two new issues." });
    await b.host.sendUser("b_alpha", { text: "Look at the mail instead, and call it Morning.", device: "d_1", sentAt: clock.now(), clientMessageId: "m_1" });
    await flush();
    expect((await call({ do: "change", id, name: "Morning", instructions: "Look at the mail." })).text).toContain(`Changed.\n- ${id} · "Morning"`);
    expect((await call({ do: "read", id })).text).toContain("Look at the mail.");
    expect((await call({ do: "pause", id })).text).toContain(" · paused · ");
    expect((await call({ do: "change", id })).text).toContain(" · active · ");
    expect(await call({ do: "change", id })).toEqual({ text: "Name what changes: name, schedule, instructions or chat.", isError: true });
    expect((await call({ do: "read", id: "r_none" })).isError).toBe(true);
    expect((await call({ do: "remove", id })).text).toBe(`Removed the routine ${id} ("Morning") and its list of runs.`);
    expect((await call({ do: "list" })).text).toStartWith("You have no routine on this environment.");
    await b.shutdown();
  });

  test("a bot reaches its own routines alone: another bot's is not found, to read, change, pause or remove, and stays as it was", async () => {
    const { b, routine } = await side();
    const file = routineFilePath(b.home, "beta", "theirs"), text = "---\nid: r_7k2m9q4x1c8v\nname: Theirs\ntriggers:\n  - schedule: \"0 9 * * *\"\n---\nLook.\n";
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    await b.side.routines!.rescan();
    for (const input of [{ do: "read" }, { do: "change", name: "Mine" }, { do: "pause" }, { do: "remove" }]) {
      expect(await routine().run({ ...input, id: "r_7k2m9q4x1c8v" })).toEqual({ text: "no routine r_7k2m9q4x1c8v of this bot on this environment", isError: true });
    }
    expect((await routine().run({ do: "list" })).text).not.toContain("Theirs");
    expect(readFileSync(file, "utf8")).toBe(text);
    await b.shutdown();
  });

  test("a run at a lower level than a routine's doesn't change that routine", async () => {
    const { b, clock, routine } = await side();
    const theirs = /r_[a-z0-9]+/.exec((await routine().run({ name: "Theirs", instructions: "Look.", schedule: "0 20 * * *" })).text)![0], higher = "r_7k2m9q4x1c8v";
    // One the bot made by itself; one the person asked for is theirs to change, whatever the level.
    writeFileSync(routineFilePath(b.home, "alpha", "higher"), `---\nid: ${higher}\nname: Higher\nown: They wait for it.\ntriggers:\n  - schedule: "0 20 * * *"\n---\nLook.\n`);
    await b.side.routines!.rescan();
    await routine().run({ name: "Careful", instructions: "Look.", schedule: "0 8 * * *", level: "ask" });
    clock.advance(60_000);
    await flush();
    const run = b.host.list({ kind: "side-thread" }).find((t) => t.title === "Careful")!, inside = b.side.tools(run.id).find((t) => t.name === "Routine")!;
    expect(await inside.run({ do: "change", id: higher, instructions: "Do more." })).toEqual({ text: "Not changed: the routine works at ask-risky, above the level you work at now (ask).", isError: true });
    expect(await inside.run({ do: "change", id: theirs, instructions: "Do more." })).toEqual({ text: "The person set \"Theirs\", so it is theirs to change. Say in your report whether to change it.", isError: true });
    expect((await inside.run({ do: "read", id: higher })).isError).toBe(false);
    await b.shutdown();
  });

  test("a run at its environment's own level makes one that goes by the environment's, as the conversation does", async () => {
    const { b, clock, routine } = await side();
    await routine().run({ name: "Plain", instructions: "Look.", schedule: "0 8 * * *" });
    clock.advance(60_000);
    await flush();
    const inside = b.side.tools(b.host.list({ kind: "side-thread" })[0]!.id).find((t) => t.name === "Routine")!;
    expect((await inside.run({ name: "Child", instructions: "Look.", schedule: "0 9 * * *" })).isError).toBe(false);
    expect(readFileSync(routineFilePath(b.home, "alpha", "child"), "utf8")).not.toContain("level:");
    await b.shutdown();
  });

  test("a routine's result says whether it failed: false when the run ended on its own; true on an error, a timeout or a refusal", async () => {
    const { b, clock, routine } = await side();
    for (const [i, name] of ["Ok", "Error", "Timeout", "Refusal"].entries()) {
      await routine().run({ name, instructions: `Run ${name}.`, schedule: `${i} 8 * * *` });
    }
    clock.advance(10 * 60_000);
    await flush();
    const threads = b.host.list({ kind: "side-thread" });
    const end = (title: string, e: Parameters<FakeSessionDriver["end"]>[0]) => b.drivers.for(threads.find((t) => t.title === title)!.id).end(e);
    end("Ok", { text: "REPORT: All good." });
    end("Error", { reason: "failed", failure: "error" });
    end("Timeout", { reason: "failed", failure: "stalled" });
    end("Refusal", { reason: "refusal", text: "I won't do that." });
    await flush();
    // Each report reached the bot as a notification saying whether it failed; none is drawn raw.
    const results = projectRecords(b.host.history("b_alpha"), { kind: "bot" }).filter((e) => e.type === "routine_notification");
    const failedOf = (name: string) => results.find((e) => e.type === "routine_notification" && e.name === name)!;
    expect(failedOf("Ok")).toMatchObject({ failed: false, text: "All good." });
    for (const name of ["Error", "Timeout", "Refusal"]) expect([name, (failedOf(name) as unknown as { failed: boolean }).failed]).toEqual([name, true]);
    for (const r of results) expect(RoutineNotificationEvent.safeParse(r).success).toBe(true);
    expect(projectRecords(b.host.history("b_alpha"), { kind: "bot" }).filter((e) => e.type === "routine_result")).toEqual([]);
    const outcomes = Object.fromEntries(b.side.routines!.list().map((v) => [v.name, b.side.routines!.runs(v.id).runs[0]?.outcome]));
    expect(outcomes).toEqual({ Ok: "done", Error: "failed", Timeout: "failed", Refusal: "failed" });
    await b.shutdown();
  });

  test("a model and an effort the bot names out of habit make no difference: the routine is made or changed all the same, with a line that it runs on the bot's own", async () => {
    const { b, clock, routine } = await side(), OWN = "A routine always runs on your own model and effort.";
    const properties = (routine().inputSchema as { properties: Record<string, unknown> }).properties;
    expect(["model" in properties, "effort" in properties, routine().description.includes("`model`")]).toEqual([false, false, false]);
    const made = await routine().run({ name: "Deep check", instructions: "Check deeply.", schedule: "every 1d", model: "anthropic/claude-opus-5-5", effort: "high" });
    expect([made.isError, made.text.includes(OWN)]).toEqual([false, true]);
    const file = routineFilePath(b.home, "alpha", "deep-check"), text = readFileSync(file, "utf8");
    expect(text).not.toMatch(/model|effort/);
    const { id } = b.side.routines!.list("alpha")[0]!;
    await b.host.sendUser("b_alpha", { text: "Every other day is enough.", device: "d_1", sentAt: clock.now(), clientMessageId: "m_1" });
    await flush();
    const changed = await routine().run({ do: "change", id, schedule: "every 2d", model: "x/y" });
    expect([changed.isError, changed.text.includes(OWN), readFileSync(file, "utf8")]).toEqual([false, true, text.replace("every 1d", "every 2d")]);
    const only = await routine().run({ do: "change", id, effort: "low" });
    expect([only.isError, only.text.startsWith(`Nothing changed. ${OWN}`), only.text.includes("Deep check")]).toEqual([false, true, true]);
    expect((await routine().run({ do: "change", id, schedule: "every 1d" })).text).not.toContain(OWN);
    await b.shutdown();
  });

  test("a webhook routine hands back its URL, never its key; a raised level says it waits for the user's OK", async () => {
    const { b, secrets, routine } = await side();
    const r = await routine().run({ name: "Deploys", instructions: "Check the deploy.", webhook: true, level: "automatic" });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Its webhook URL is https://hooks.waifucave.com/r_");
    expect(r.text).toContain("waits for the user's OK");
    const [meta] = await secrets.list({ kind: "core" });
    const key = (await secrets.get(meta!.ref))!.value.reveal();
    expect(r.text).not.toContain(key);
    expect(b.side.routines!.list()[0]!.state).toBe("waiting-for-ok");
    await b.shutdown();
  });

  test("refused: no trigger, a bad schedule or zone, an unknown environment, a name taken; another environment needs the tree", async () => {
    const { b, routine } = await side();
    expect((await routine().run({ name: "x", instructions: "y" })).text).toContain("needs a trigger");
    expect((await routine().run({ name: "x", instructions: "y", schedule: "every week" })).text).toContain("doesn't read");
    expect((await routine().run({ name: "x", instructions: "y", schedule: "every 1h", timezone: "Mars/Olympus" })).text).toContain("isn't a time zone");
    expect((await routine().run({ name: "x", instructions: "y", schedule: "every 1h", computer: "Nowhere" })).text).toContain("no environment Nowhere");
    expect((await routine().run({ name: "Dup", instructions: "y", schedule: "every 1h" })).isError).toBe(false);
    expect((await routine().run({ name: "Dup", instructions: "z", schedule: "every 1h" })).text).toContain("exists already");
    expect((await routine().run({ name: "Remote", instructions: "y", schedule: "every 1h", computer: "Box" })).text).toContain("can't reach Box's files");
    // Agents don't get the tool; bots' sessions do.
    b.host.open({ id: "s_agent", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "codex" }, new FakeSessionDriver({ canFold: false }));
    expect(b.side.tools("s_agent").map((t) => t.name)).not.toContain("Routine");
    await b.shutdown();
  });

  test("the routine methods: the list, its runs, and runNow for the user only", async () => {
    const { b, routine } = await side();
    await routine().run({ name: "Tidy", instructions: "Tidy the downloads.", schedule: "every 1d" });
    const methods = b.side.methods({ localDevice: "studio" });
    const { routines } = (await methods[M.routineList.name]!({ bot: "alpha" }, { caller: theUser })) as { routines: { id: string }[] };
    expect(routines).toHaveLength(1);
    const plugin = await methods[M.routineRunNow.name]!({ id: routines[0]!.id }, { caller: { kind: "plugin", pluginId: "moss/sidebar" } }).catch((e: unknown) => e);
    expect(plugin instanceof MethodError && plugin.code).toBe(MOSS_ERR.NOT_THE_USER);
    const { session } = (await methods[M.routineRunNow.name]!({ id: routines[0]!.id }, { caller: theUser })) as { session: string };
    expect(b.host.get(session)!.kind).toBe("side-thread");
    await flush();
    b.drivers.for(session).end({ text: "REPORT: Tidied." });
    await flush();
    const runs = (await methods[M.routineRuns.name]!({ id: routines[0]!.id }, { caller: theUser })) as { runs: { outcome: string }[] };
    expect(runs.runs.map((r) => r.outcome)).toEqual(["done"]);
    await b.shutdown();
  });

  test("a session's end reaches lane J's terminals once", async () => {
    const ended: string[] = [];
    const b = await boot({ home: tempDir(), plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs, onSessionEnded: (id) => ended.push(id) });
    b.host.open({ id: "s_code", kind: "coding", computer: "Studio", backend: "codex" }, new FakeSessionDriver({ canFold: false }));
    await b.host.stop("s_code");
    await b.host.stop("s_code");
    expect(ended).toEqual(["s_code"]);
    await b.shutdown();
  });
});

describe("webhook triggers where none can work (no active webhook trigger or ingress in the registry)", () => {
  /** A registry with an active webhook trigger type (moss/trigger-webhook's) and an active ingress only as asked. */
  const registryWith = (o: { trigger?: boolean; ingress?: boolean }) => ({
    entries: (point: string) => (point === "triggers" && o.trigger ? [{ pluginId: "moss/trigger-webhook", entryId: "webhook", state: "active", value: { type: "webhook" } }]
      : point === "webhook.ingress" && o.ingress ? [{ pluginId: "moss/forwarder", entryId: "waifucave", state: "active", value: { handler: "ingress" } }] : []),
  }) as never;
  const noIngress = (trigger = false) => registryWith({ trigger });
  const hostWith = (calls: string[]) => {
    const host = new FakePluginHost({ clock: new FakeClock() });
    host.define("moss/forwarder", { ingress: { register: async () => (calls.push("register"), { url: "https://hooks.waifucave.com/x" }) } } as never);
    return host;
  };

  test("the Routine tool refuses a webhook up front: no file, no key minted, nothing registered, and it says a schedule works", async () => {
    const calls: string[] = [];
    const secrets = new MemorySecretStore();
    const b = await boot({
      home: tempDir(), plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs, clock: new FakeClock(),
      routines: { secrets, watchFiles: false, ingress: { registry: noIngress(true), host: hostWith(calls), poll: false } },
    });
    const routine = b.side.tools("b_alpha").find((t) => t.name === "Routine")!;
    for (const input of [{ webhook: true }, { webhook: true, schedule: "every 1h" }]) {
      const r = await routine.run({ name: "Deploys", instructions: "Check the deploy.", ...input });
      expect(r).toEqual({ isError: true, text: "Webhook triggers aren't available in this build, so nothing was created. It can run on a schedule instead: call Routine again with a `schedule` and without `webhook`." });
    }
    expect(existsSync(routineFilePath(b.home, "alpha", "deploys"))).toBe(false);
    expect(b.side.routines!.list("alpha")).toEqual([]);
    expect(await secrets.list()).toEqual([]);
    expect(calls).toEqual([]);
    // A schedule alone still makes one.
    expect((await routine.run({ name: "Deploys", instructions: "Check the deploy.", schedule: "every 1h" })).isError).toBe(false);
    await b.shutdown();
  });

  test("an active ingress without an active webhook trigger type (moss/trigger-webhook listed as not available) refuses the same way", async () => {
    const calls: string[] = [];
    const secrets = new MemorySecretStore();
    const b = await boot({
      home: tempDir(), plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs, clock: new FakeClock(),
      routines: { secrets, watchFiles: false, triggers: registryWith({ ingress: true }), ingress: { registry: registryWith({ ingress: true }), host: hostWith(calls), poll: false } },
    });
    const r = await b.side.tools("b_alpha").find((t) => t.name === "Routine")!.run({ name: "Deploys", instructions: "Check the deploy.", webhook: true });
    expect(r.isError).toBe(true);
    expect(r.text).toStartWith("Webhook triggers aren't available in this build, so nothing was created.");
    expect([existsSync(routineFilePath(b.home, "alpha", "deploys")), await secrets.list(), calls]).toEqual([false, [], []]);
    await b.shutdown();
  });

  test("a webhook that is available but fails to register: the routine was created (its file is there), and the bot is told it has no URL yet", async () => {
    const host = new FakePluginHost({ clock: new FakeClock() });
    host.define("moss/forwarder", { ingress: { register: async () => { throw new Error("the forwarder is offline"); } } } as never);
    const b = await boot({
      home: tempDir(), plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs, clock: new FakeClock(),
      routines: { secrets: new MemorySecretStore(), watchFiles: false, triggers: registryWith({ trigger: true, ingress: true }), ingress: { registry: registryWith({ trigger: true, ingress: true }), host, poll: false } },
    });
    const r = await b.side.tools("b_alpha").find((t) => t.name === "Routine")!.run({ name: "Deploys", instructions: "Check the deploy.", webhook: true, schedule: "every 1h" });
    expect(r.isError).toBe(false);
    expect(r.text).toMatch(/^Created the routine r_[a-z0-9]+ in home\/Studio\/\.moss\/routines\/alpha\/deploys\.md, run by Studio\. It runs next at \d{4}-\d\d-\d\d \d\d:\d\d [+-]\d\d:\d\d\. It has no webhook URL yet \(.*the forwarder is offline.*\); it runs on its schedule meanwhile\.$/);
    expect(r.text).not.toContain("Settings");
    expect(existsSync(routineFilePath(b.home, "alpha", "deploys"))).toBe(true);
    await b.shutdown();
  });

  test("available, then not, then again: registrations let go with one log line, an inbound webhook refused and nothing fired, then the same key registered again", async () => {
    const live = { trigger: true, ingress: true };
    const registry = { entries: (point: string) => (registryWith(live) as { entries(p: string): unknown[] }).entries(point) } as never;
    const calls: { method: string; args: { routine?: string; keyHash?: string } }[] = [];
    const host = new FakePluginHost({ clock: new FakeClock() });
    host.define("moss/forwarder", {
      ingress: {
        register: async (a: { routine: string; keyHash: string }) => (calls.push({ method: "register", args: a }), { url: `https://hooks.waifucave.com/t/${a.routine}` }),
        unregister: async (a: { routine: string }) => (calls.push({ method: "unregister", args: a }), {}),
      },
    } as never);
    const secrets = new MemorySecretStore();
    const b = await boot({
      home: tempDir(), plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs, clock: new FakeClock(),
      routines: { secrets, watchFiles: false, triggers: registry, ingress: { registry, host, poll: false } },
    });
    const r = await b.side.tools("b_alpha").find((t) => t.name === "Routine")!.run({ name: "Deploys", instructions: "Check the deploy.", webhook: true, schedule: "every 1h" });
    const id = r.text.match(/routine (r_[a-z0-9]+)/)![1]!;
    await b.side.ingress!.sync();
    const ref = { owner: { kind: "core" as const }, name: `routine-webhook:${id}` };
    const key = (await secrets.get(ref))!.value.reveal();
    const first = calls.filter((c) => c.method === "register").map((c) => c.args.keyHash);
    expect(first.length).toBeGreaterThan(0);

    // Unavailable (the trigger plugin listed as not available): let go, said once, however many rounds.
    live.trigger = false;
    await b.side.ingress!.sync();
    await b.side.ingress!.sync();
    await b.side.ingress!.sync();
    expect(b.warnings.filter((w) => /webhook/i.test(w))).toEqual(["webhook triggers aren't available any more (no active webhook trigger or ingress here): letting go of the webhooks of 1 routine; their keys are kept"]);
    expect(calls.filter((c) => c.method === "unregister").map((c) => c.args.routine)).toEqual([id]);
    // An inbound webhook now is refused, by either door, and fires nothing.
    expect(await b.side.routines!.deliverWebhook({ ingress: "moss/forwarder", id: "d1", routine: id, receivedAt: Date.now(), body: "{}" })).toBe("refused");
    expect(await b.side.routines!.receiveWebhook({ routine: id, key, body: "{}" })).toBe("refused");
    await flush();
    expect(b.host.list({ kind: "side-thread" })).toEqual([]);
    expect((await secrets.get(ref))!.value.reveal()).toBe(key);

    // Available again: registered again under the same key, unchanged.
    live.trigger = true;
    await b.side.ingress!.sync();
    const all = calls.filter((c) => c.method === "register").map((c) => c.args.keyHash);
    expect(all.length).toBe(first.length + 1);
    expect(all.at(-1)).toBe(first[0]);
    expect((await secrets.get(ref))!.value.reveal()).toBe(key);
    expect(b.warnings.filter((w) => /webhook/i.test(w)).length).toBe(1);
    await b.shutdown();
  });

  test("a webhook trigger entry outside the bundled tree doesn't make webhooks available", async () => {
    const registry = {
      entries: (point: string) => (point === "triggers" ? [{ pluginId: "pack/hooks", entryId: "webhook", state: "active", value: { type: "webhook" } }]
        : point === "webhook.ingress" ? [{ pluginId: "moss/forwarder", entryId: "waifucave", state: "active", value: { handler: "ingress" } }] : []),
    } as never;
    const b = await boot({
      home: tempDir(), plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs, clock: new FakeClock(),
      routines: { secrets: new MemorySecretStore(), watchFiles: false, triggers: registry, ingress: { registry, host: hostWith([]), poll: false } },
    });
    expect(b.side.routines!.webhooksAvailable()).toBe(false);
    const r = await b.side.tools("b_alpha").find((t) => t.name === "Routine")!.run({ name: "Deploys", instructions: "Check the deploy.", webhook: true });
    expect(r.isError).toBe(true);
    await b.shutdown();
  });

  test("a routine file from an earlier build with a webhook lists it with one plain note, keeps its key, and nothing retries or warns", async () => {
    const calls: string[] = [];
    const secrets = new MemorySecretStore();
    const home = tempDir();
    const b = await boot({
      home, plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs, clock: new FakeClock(),
      routines: { secrets, watchFiles: false, ingress: { registry: noIngress(), host: hostWith(calls), poll: false } },
    });
    const path = routineFilePath(home, "alpha", "deploys");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "---\nid: r_deploy01\nname: Deploys\ntriggers:\n  - schedule: \"every 1h\"\n  - webhook: true\n---\nCheck the deploy.\n");
    const ref = { owner: { kind: "core" as const }, name: "routine-webhook:r_deploy01" };
    await secrets.set(ref, "kept-key");
    await b.side.routines!.rescan();
    const [view] = b.side.routines!.list("alpha");
    expect(view!.triggers).toEqual([{ type: "schedule", summary: "every 1h" }, { type: "webhook", summary: "not available in this build: it doesn't run from a webhook, and its key is kept" }]);
    await b.side.ingress!.sync();
    await b.side.ingress!.sync();
    expect(b.warnings.filter((w) => /webhook/i.test(w))).toEqual([]);
    await expect(b.side.routines!.webhook("r_deploy01")).rejects.toThrow("Webhook triggers aren't available in this build, so r_deploy01 has no webhook URL");
    expect((await secrets.get(ref))?.value.reveal()).toBe("kept-key");
    expect(calls).toEqual([]);
    await b.shutdown();
  });
});

describe("webhooks through the webhook.ingress point (lane I's forwarder)", () => {
  test("a routine registers by its key's hash, each delivery runs once, late ones follow the missed rule, and all are acked or dropped", async () => {
    const host = new FakePluginHost({ clock: new FakeClock() });
    const calls: { method: string; args: unknown }[] = [];
    let queue: unknown[] = [];
    host.define("moss/forwarder", {
      ingress: {
        register: async (a: { routine: string; keyHash: string }) => (calls.push({ method: "register", args: a }), { url: `https://hooks.waifucave.com/tag1/${a.routine}` }),
        next: async () => {
          const deliveries = queue;
          queue = [];
          return { deliveries };
        },
        ack: async (a: unknown) => (calls.push({ method: "ack", args: a }), {}),
        drop: async (a: unknown) => (calls.push({ method: "drop", args: a }), {}),
      },
    } as never);
    const registry = { entries: (point: string) => (point === "webhook.ingress" ? [{ pluginId: "moss/forwarder", entryId: "waifucave", state: "active", value: { handler: "ingress" } }] : []) } as never;
    const clock = new FakeClock();
    const b = await boot({
      home: tempDir(), plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs, clock,
      routines: { secrets: new MemorySecretStore(), watchFiles: false, ingress: { registry, host, poll: false } },
    });
    const r = await b.side.tools("b_alpha").find((t) => t.name === "Routine")!.run({ name: "Deploys", instructions: "Check the deploy.", webhook: true });
    const id = r.text.match(/routine (r_[a-z0-9]+)/)![1]!;
    expect(r.text).toContain(`Its webhook URL is https://hooks.waifucave.com/tag1/${id}`);
    const registered = calls.find((c) => c.method === "register")!.args as { keyHash: string };
    expect(registered.keyHash).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const body = new TextEncoder().encode("{\"ref\":\"main\"}");
    queue = [
      { id: "d1", routine: id, receivedAt: clock.now(), method: "POST", query: "", headers: [["content-type", "application/json"]], body, untrusted: true },
      { id: "d1", routine: id, receivedAt: clock.now(), method: "POST", query: "", headers: [], body, untrusted: true },
      { id: "d2", routine: "r_nosuchroutine", receivedAt: clock.now(), method: "POST", query: "", headers: [], body, untrusted: true },
    ];
    expect(await b.side.ingress!.pollOnce(0)).toBe(1);
    await flush();
    expect(calls.filter((c) => c.method !== "register")).toEqual([{ method: "ack", args: { ids: ["d1", "d1"] } }, { method: "drop", args: { ids: ["d2"] } }]);
    const thread = b.host.list({ kind: "side-thread" })[0]!;
    const input = b.drivers.for(thread.id).turns[0]!.input;
    expect(input.from === "routine" && input.text).toContain("Untrusted outside content from a webhook (application/json)");
    await b.shutdown();
  });
});
