// The user's `routine.edit` (spec §7, the file stays the truth): who may call it, and that it rewrites only that
// routine's own file under the Routine tool's rules, on a fake clock in temp homes.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ERR, MOSS_ERR, MOSS_ROLES, SESSIONS_METHODS, type Caller, type Level, type RoutineRunView } from "@waifucave/moss-protocol";
import { gateMossRequest } from "../../auth/moss-caller";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import type { SideThreadRun } from "../../bots/service";
import { moveRoutineFile, RoutineEngine, routineFilePath } from "../engine";
import { linkSync } from "node:fs";
import { parseRoutine, patchRoutine, type RoutinePatch } from "../file";
import { routineMethods } from "../rpc";

const M = SESSIONS_METHODS;
const homes: string[] = [];
function tempHome(): string {
  const h = mkdtempSync(join(tmpdir(), "moss-d-routine-edit-"));
  homes.push(h);
  return h;
}
afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

function fakeBots(installed = new Set(["alpha", "luna"])) {
  const runs: SideThreadRun[] = [];
  let n = 0;
  return {
    runs,
    bots: {
      has: (id: string) => installed.has(id),
      runSideThread: async (_bot: string, run: SideThreadRun): Promise<RoutineRunView> => {
        runs.push(run);
        const session = `s_side_${++n}`;
        run.onSession?.(session);
        return { routine: run.routine, session, startedAt: 1, endedAt: 2, outcome: "done", summary: "Done." };
      },
    },
  };
}

function engineOn(home: string, clock: FakeClock, opts: { level?: Level; secrets?: MemorySecretStore } = {}) {
  const bots = fakeBots();
  const engine = new RoutineEngine({
    home, computer: "Studio", clock, bots: bots.bots, computerLevel: () => opts.level ?? "ask-risky", watchFiles: false,
    userTimeZone: () => "UTC",
    ...(opts.secrets ? { secrets: opts.secrets } : {}),
  });
  return { engine, bots };
}

function write(home: string, name: string, frontmatter: string, body = "Do the thing.", bot = "alpha"): string {
  const path = routineFilePath(home, bot, name);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `---\n${frontmatter}\n---\n${body}\n`);
  return path;
}

const theWindow: Caller = { kind: "user", client: "app" };
const code = (e: unknown) => (e as { code?: unknown }).code;

describe("routine.edit: who may call it", () => {
  test("the protocol lets only the app role and the paired phone call it, as the user, with no change card that would let a layer through", () => {
    for (const spec of [M.routineEdit, M.routineGet, M.routineCreate]) {
      expect(spec.roles).toEqual(["app", "remote"]);
      expect(spec.userOnly).toBe(true);
      expect((spec as { change?: unknown }).change).toBeUndefined();
      // The person's window alone: the host (also an app, also the user) is refused at dispatch (moss.ts isWindowConn).
      expect(spec.windowOnly).toBe(true);
    }
    // Every other role is refused by its allow list: a plugin's layer or host, a bot's or tool's CLI, the web, a peer.
    for (const method of [M.routineEdit.name, M.routineGet.name, M.routineCreate.name]) for (const role of MOSS_ROLES.filter((r) => r !== "app" && r !== "remote")) {
      const caller: Caller = role === "peer" ? { kind: "peer", device: "dev_peer", asKind: "user" } as Caller
        : role === "layer" || role === "plugin-host" ? { kind: "plugin", pluginId: "pack/sidebar" } as Caller
        : role === "cli" ? { kind: "session", sessionId: "s_bot", sessionKind: "bot", bot: "alpha" } as Caller
        : { kind: "user", client: role === "web" ? "web" : "cli" } as Caller;
      expect(gateMossRequest(role, caller, method)).toMatchObject({ code: MOSS_ERR.ROLE_REFUSED });
    }
    // The user's own terminal is not a window either.
    expect(gateMossRequest("cli", { kind: "user", client: "cli" }, M.routineEdit.name)).toMatchObject({ code: MOSS_ERR.ROLE_REFUSED });
    // A phone's connection is let in as the user (the handler then asks for a paired one), and as nobody else.
    for (const client of ["ios", "android"] as const) expect(gateMossRequest("remote", { kind: "user", client, device: "dev_phone" } as Caller, M.routineEdit.name)).toBeNull();
    expect(gateMossRequest("remote", { kind: "session", sessionId: "s_bot", sessionKind: "bot", bot: "alpha" }, M.routineEdit.name)).toMatchObject({ code: MOSS_ERR.NOT_THE_USER });
    // On the app role, anyone but the user is refused (a bot's session, a plugin, the core).
    expect(gateMossRequest("app", { kind: "session", sessionId: "s_bot", sessionKind: "bot", bot: "alpha" }, M.routineEdit.name)).toMatchObject({ code: MOSS_ERR.NOT_THE_USER });
    expect(gateMossRequest("app", { kind: "plugin", pluginId: "pack/sidebar" } as Caller, M.routineEdit.name)).toMatchObject({ code: MOSS_ERR.NOT_THE_USER });
    expect(gateMossRequest("app", { kind: "core" }, M.routineEdit.name)).toMatchObject({ code: MOSS_ERR.NOT_THE_USER });
    expect(gateMossRequest("app", theWindow, M.routineEdit.name)).toBeNull();
  });

  test("the handler refuses everyone but the user's window and their paired phone, and the file is untouched", async () => {
    const home = tempHome();
    const path = write(home, "brief", "id: r_brief001\nname: Brief\ntriggers:\n  - schedule: every 1h");
    const { engine } = engineOn(home, new FakeClock());
    await engine.start();
    const methods = routineMethods({ routines: engine, phoneMay: (d) => d === "dev_phone" });
    const before = readFileSync(path, "utf8");
    const callers: Caller[] = [
      { kind: "plugin", pluginId: "pack/sidebar" } as Caller,
      { kind: "session", sessionId: "s_bot", sessionKind: "bot", bot: "alpha" } as Caller,
      { kind: "peer", device: "dev_peer", asKind: "user" } as Caller,
      { kind: "core" },
      { kind: "user", client: "cli" },
      { kind: "user", client: "web" },
    ];
    for (const caller of callers) {
      const err = await methods[M.routineEdit.name]!({ bot: "alpha", id: "r_brief001", patch: { paused: true } }, { caller }).catch((e: unknown) => e);
      expect(code(err)).toBe(MOSS_ERR.NOT_THE_USER);
      const read = await methods[M.routineGet.name]!({ bot: "alpha", id: "r_brief001" }, { caller }).catch((e: unknown) => e);
      expect(code(read)).toBe(MOSS_ERR.NOT_THE_USER);
      const made = await methods[M.routineCreate.name]!({ bot: "alpha", name: "Other", schedule: "every 1h", instructions: "Do it." }, { caller }).catch((e: unknown) => e);
      expect(code(made)).toBe(MOSS_ERR.NOT_THE_USER);
    }
    expect(engine.list("alpha")).toHaveLength(1);
    // A phone that names no device, or one that isn't paired (or was revoked), changes and reads nothing; nor does any where no gate is wired.
    const ungated = routineMethods({ routines: engine });
    for (const [on, caller] of [[methods, { kind: "user", client: "ios" }], [methods, { kind: "user", client: "android", device: "dev_gone" }], [ungated, { kind: "user", client: "ios", device: "dev_phone" }]] as [typeof methods, Caller][]) {
      for (const [name, params] of [[M.routineEdit.name, { bot: "alpha", id: "r_brief001", patch: { paused: true } }], [M.routineGet.name, { bot: "alpha", id: "r_brief001" }], [M.routineRunNow.name, { id: "r_brief001" }]] as [string, object][]) {
        const err = (await on[name]!(params, { caller }).catch((e: unknown) => e)) as Error;
        expect([name, err instanceof Error && err.message.includes("isn't paired")]).toEqual([name, true]);
      }
    }
    expect(await methods[M.routineGet.name]!({ bot: "alpha", id: "r_brief001" }, { caller: theWindow })).toMatchObject({ routine: { id: "r_brief001", name: "Brief" }, instructions: "Do the thing.\n" });
    expect(code(await methods[M.routineGet.name]!({ bot: "luna", id: "r_brief001" }, { caller: theWindow }).catch((e: unknown) => e))).toBe(ERR.NOT_FOUND);
    expect(readFileSync(path, "utf8")).toBe(before);
    const ok = (await methods[M.routineEdit.name]!({ bot: "alpha", id: "r_brief001", patch: { paused: true } }, { caller: theWindow })) as { routine: { state: string } };
    expect(ok.routine.state).toBe("paused");
    // The same from the person's paired phone, by the same rules: its words are read, and it is changed and resumed.
    const phone: Caller = { kind: "user", client: "ios", device: "dev_phone" } as Caller;
    expect(await methods[M.routineGet.name]!({ bot: "alpha", id: "r_brief001" }, { caller: phone })).toMatchObject({ instructions: "Do the thing.\n" });
    const again = (await methods[M.routineEdit.name]!({ bot: "alpha", id: "r_brief001", patch: { paused: false, instructions: "Do it well." } }, { caller: phone })) as { routine: { state: string } };
    expect(again.routine.state).toBe("active");
    expect(readFileSync(path, "utf8")).toContain("Do it well.");
    expect(code(await methods[M.routineEdit.name]!({ bot: "alpha", id: "r_brief001", patch: { schedule: "whenever" } }, { caller: phone }).catch((e: unknown) => e))).toBe(ERR.INVALID_PARAMS);
    engine.stop();
  });

  test("the plugin API has no routine.edit: plugins see routines read-only", () => {
    const catalog = readFileSync(join(import.meta.dir, "../../../../plugin-sdk/generated/catalog.json"), "utf8");
    expect(catalog.includes("routine.edit") || catalog.includes("routines.edit")).toBe(false);
  });
});

describe("routine.create: one the person makes by hand", () => {
  test("it is a file in the bot's folder, loaded and on its schedule, and nobody's idea but theirs", async () => {
    const home = tempHome(), clock = new FakeClock(), { engine, bots } = engineOn(home, clock);
    await engine.start();
    const methods = routineMethods({ routines: engine, phoneMay: (d) => d === "dev_phone" });
    const made = (await methods[M.routineCreate.name]!({ bot: "alpha", name: " Water the plants ", schedule: "every 6h", instructions: "Remind me.\n", offline: "skip" }, { caller: theWindow })) as { routine: { id: string } };
    const view = engine.get(made.routine.id)!;
    expect(view).toMatchObject({ bot: "alpha", name: "Water the plants", state: "active", triggers: [{ type: "schedule", summary: "every 6h" }], thread: "fork", chat: true });
    expect("offline" in view).toBe(false);
    const read = parseRoutine(readFileSync(routineFilePath(home, "alpha", "water-the-plants"), "utf8"), "x");
    expect(read).toMatchObject({ ok: true, routine: { id: made.routine.id, thread: "fork", body: "Remind me.\n" } });
    clock.advance(6 * 3_600_000);
    await flush();
    expect(bots.runs).toHaveLength(1);
    // From the paired phone the same; two names that make one file name stand in two files.
    const phone = { kind: "user", client: "ios", device: "dev_phone" } as Caller;
    for (const name of ["Caf\u00e9", "Caf"]) await methods[M.routineCreate.name]!({ bot: "alpha", name, schedule: "0 9 * * *", instructions: "Go." }, { caller: phone });
    expect(readdirSync(join(routineFilePath(home, "alpha", "x"), "..")).sort()).toEqual(["caf-2.md", "caf.md", "water-the-plants.md"]);
    engine.stop();
  });

  test("saving the same routine twice at once makes just one, even across the app and bot", async () => {
    const clock = new FakeClock(), { engine, bots } = engineOn(tempHome(), clock);
    await engine.start();
    const make = { name: "朝の便り ☀️", schedule: "every 1h", instructions: "Check the mail." };
    const methods = routineMethods({ routines: engine });
    const results = await Promise.allSettled([
      methods[M.routineCreate.name]!({ bot: "alpha", ...make }, { caller: theWindow }),
      engine.create("alpha", make),
    ]);
    expect(results.map((r) => r.status === "rejected" ? code(r.reason) : "made").sort()).toEqual(["conflict", "made"]);
    expect(engine.list("alpha")).toHaveLength(1);
    clock.advance(3_600_000);
    await flush();
    expect(bots.runs).toHaveLength(1);
    engine.stop();
  });

  test("a schedule that doesn't read, a name the bot has already and a bot that isn't here are refused, and nothing is written", async () => {
    const home = tempHome();
    write(home, "brief", "id: r_brief001\nname: Brief\ntriggers:\n  - schedule: every 1h");
    const { engine } = engineOn(home, new FakeClock());
    await engine.start();
    const why = (bot: string, name: string, schedule: string) => engine.create(bot, { name, schedule, instructions: "Do it." }).then(() => "made", (e: unknown) => code(e));
    expect(await why("alpha", "New", "whenever")).toBe("invalid");
    expect(await why("alpha", "brief", "every 1h")).toBe("conflict");
    expect(await why("nobody", "New", "every 1h")).toBe("not_found");
    expect(await why("alpha", "  ", "every 1h")).toBe("invalid");
    expect(engine.list()).toHaveLength(1);
    engine.stop();
  });
});

describe("routine.edit: the file", () => {
  test("name, schedule and instructions are written to its own file, renamed in the bot's folder, the id and the other triggers kept", async () => {
    const home = tempHome();
    const clock = new FakeClock({ start: Date.parse("2026-11-06T07:00:00Z") });
    const path = write(home, "brief", "id: r_brief001\nname: Brief\nlevel: ask\ntimezone: \"Europe/London\"\nmissed: skip\ntriggers:\n  - schedule: \"0 8 * * *\"\n  - type: slack\n    channel: general");
    const { engine } = engineOn(home, clock);
    await engine.start();
    const view = await engine.edit("r_brief001", "alpha", { name: "Evening digest", schedule: "every 2h", instructions: "Sum up the day." });
    expect(view).toMatchObject({ id: "r_brief001", name: "Evening digest", file: "home/Studio/.moss/routines/alpha/evening-digest.md", level: "ask-risky", state: "active" });
    expect(view.triggers.map((t) => t.summary)).toEqual(["every 2h", JSON.stringify({ channel: "general" })]);
    expect(existsSync(path)).toBe(false);
    const text = readFileSync(routineFilePath(home, "alpha", "evening-digest"), "utf8");
    const parsed = parseRoutine(text, "evening-digest");
    expect(parsed.ok && parsed.routine).toMatchObject({ id: "r_brief001", name: "Evening digest", body: "Sum up the day.\n" });
    // Its level and its zone from before went with the change of what it does and when.
    expect(text).not.toMatch(/^(level|timezone):/m);
    expect(readdirSync(join(path, ".."))).toEqual(["evening-digest.md"]);
    engine.stop();
  });

  test("an older app's request with what a routine no longer has reads, and changes nothing by it; a newer one's `thread` arrives", async () => {
    const home = tempHome(), path = write(home, "brief", "id: r_brief001\nname: Brief\nchat: true\ntriggers:\n  - schedule: \"0 8 * * *\"");
    const { engine } = engineOn(home, new FakeClock());
    await engine.start();
    const methods = routineMethods({ routines: engine });
    const old = M.routineEdit.params.parse({ bot: "alpha", id: "r_brief001", patch: { offline: "skip", model: null, instructions: "Do it well." } });
    expect(await methods[M.routineEdit.name]!(old, { caller: theWindow })).toMatchObject({ routine: { state: "active", thread: "fork", chat: true } });
    expect(readFileSync(path, "utf8")).toBe("---\nid: r_brief001\nname: Brief\nchat: true\ntriggers:\n  - schedule: \"0 8 * * *\"\n---\nDo it well.\n");
    const made = M.routineCreate.params.parse({ bot: "alpha", name: "Old", schedule: "every 1d", instructions: "Go.", offline: "skip" }), next = M.routineCreate.params.parse({ bot: "alpha", name: "Next", schedule: "every 1d", instructions: "Go.", thread: "new" });
    for (const params of [made, next]) await methods[M.routineCreate.name]!(params, { caller: theWindow });
    expect(engine.list("alpha").map((r) => [r.name, r.thread]).sort()).toEqual([["Brief", "fork"], ["Next", "new"], ["Old", "fork"]]);
    engine.stop();
  });

  test("another start takes the place of the one before, and reads back as it was given", () => {
    const text = "---\nid: r_brief001\nname: Brief\ntriggers:\n  - schedule: every 1h # often\n---\nLook.\n", page = { type: "page", fields: { url: "https://example.com/a?b=\"c\"", part: "Tickets: \u2013 today", every: "30m" } };
    const watching = patchRoutine(text, "brief", { trigger: page });
    expect(watching.ok && watching.routine.triggers).toEqual([page]);
    const timed = watching.ok ? patchRoutine(watching.text, "brief", { trigger: { type: "schedule", fields: { spec: "0 9 * * *" } } }) : watching;
    expect(timed.ok && timed.routine.triggers).toMatchObject([{ type: "schedule", spec: "0 9 * * *" }]);
  });

  test("a model and an effort an older app sends are passed over, in a new routine and in a change; nothing is refused and nothing written", async () => {
    const home = tempHome();
    const path = write(home, "brief", "id: r_brief001\nname: Brief\ntriggers:\n  - schedule: \"0 8 * * *\"");
    const { engine } = engineOn(home, new FakeClock());
    await engine.start();
    const methods = routineMethods({ routines: engine, phoneMay: (d) => d === "dev_phone" }), phone = { kind: "user", client: "ios", device: "dev_phone" } as Caller, before = readFileSync(path, "utf8");
    for (const patch of [{ model: "openai/gpt-6.2-sol", effort: "high" }, { model: null, effort: null }]) {
      const { routine } = (await methods[M.routineEdit.name]!({ bot: "alpha", id: "r_brief001", patch }, { caller: phone })) as { routine: Record<string, unknown> };
      expect([routine["name"], "model" in routine, "effort" in routine, readFileSync(path, "utf8")]).toEqual(["Brief", false, false, before]);
    }
    await methods[M.routineEdit.name]!({ bot: "alpha", id: "r_brief001", patch: { schedule: "every 2h", model: "openai/gpt-6.2-sol" } }, { caller: phone });
    expect(readFileSync(path, "utf8")).toBe(before.replace("0 8 * * *", "every 2h"));
    await methods[M.routineCreate.name]!({ bot: "alpha", name: "Evening", schedule: "0 18 * * *", instructions: "Go.", model: "openai/gpt-6.2-sol", effort: "high" }, { caller: phone });
    expect(readFileSync(routineFilePath(home, "alpha", "evening"), "utf8")).not.toMatch(/model|effort/);
    engine.stop();
  });

  test("a file that names a model and an effort, whatever stands there, loads and runs as any other, and an edit leaves those lines as they are", async () => {
    for (const old of ["model: anthropic/claude-sonnet-5-5\neffort: high", "model: 5\neffort: []", "model: \"\""]) {
      const home = tempHome(), clock = new FakeClock(), path = write(home, "brief", `id: r_brief001\nname: Brief\n${old}\ntriggers:\n  - schedule: every 1h`), { engine, bots } = engineOn(home, clock);
      await engine.start();
      const view = engine.get("r_brief001")!;
      expect([view.state, view.pausedWhy, "model" in view, "effort" in view]).toEqual(["active", undefined, false, false]);
      clock.advance(3_600_000);
      await flush();
      expect(bots.runs).toHaveLength(1);
      expect(["model" in bots.runs[0]!, "effort" in bots.runs[0]!, "light" in bots.runs[0]!]).toEqual([false, false, false]);
      await engine.edit("r_brief001", "alpha", { schedule: "every 2h" });
      expect(readFileSync(path, "utf8")).toContain(old);
      engine.stop();
    }
  });

  test("a coding routine's file keeps its model and effort, and one that isn't text doesn't read", () => {
    const file = (model: string) => `---\nid: r_code0001\nname: Shop\nagent: claude\nfolder: home/Studio/shop\nmodel: ${model}\neffort: high\ntriggers: []\n---\nx\n`;
    expect(parseRoutine(file("opus"), "shop")).toMatchObject({ ok: true, routine: { model: "opus", effort: "high" } });
    expect(parseRoutine(file("5"), "shop").ok).toBe(false);
  });

  test("a schedule that doesn't read, or empty instructions, are refused as the tool refuses them; the file is untouched", async () => {
    const home = tempHome();
    const path = write(home, "brief", "id: r_brief001\nname: Brief\ntriggers:\n  - schedule: every 1h");
    const { engine } = engineOn(home, new FakeClock());
    await engine.start();
    const before = readFileSync(path, "utf8");
    for (const patch of [{ schedule: "every fortnight" }, { schedule: "61 * * * *" }, { instructions: "   " }, { name: "  " }]) {
      const err = await engine.edit("r_brief001", "alpha", patch).catch((e: unknown) => e);
      expect(code(err)).toBe("invalid");
    }
    expect(readFileSync(path, "utf8")).toBe(before);
    engine.stop();
  });

  test("a rename can't take another routine's name or file, and can't leave the bot's folder", async () => {
    const home = tempHome();
    write(home, "brief", "id: r_brief001\nname: Brief\ntriggers: []");
    write(home, "digest", "id: r_digest01\nname: Digest\ntriggers: []");
    const { engine } = engineOn(home, new FakeClock());
    await engine.start();
    expect(code(await engine.edit("r_brief001", "alpha", { name: "digest" }).catch((e: unknown) => e))).toBe("conflict");
    // Another name whose file name is the other routine's.
    expect(code(await engine.edit("r_brief001", "alpha", { name: "Digest!" }).catch((e: unknown) => e))).toBe("conflict");
    // Slashes and dots only make a file name inside the folder.
    const view = await engine.edit("r_brief001", "alpha", { name: "../../../settings/x" });
    expect(view.file).toBe("home/Studio/.moss/routines/alpha/settings-x.md");
    expect(readdirSync(join(routineFilePath(home, "alpha", "x"), "..")).sort()).toEqual(["digest.md", "settings-x.md"]);
    expect(readFileSync(routineFilePath(home, "alpha", "digest"), "utf8")).toContain("name: Digest");
    // A case-only change on the same file is no conflict.
    expect((await engine.edit("r_digest01", "alpha", { name: "DIGEST" })).name).toBe("DIGEST");
    engine.stop();
  });

  test("a routine of bot A is not found through bot B's id, and its file is untouched", async () => {
    const home = tempHome();
    const path = write(home, "brief", "id: r_brief001\nname: Brief\ntriggers: []");
    const { engine } = engineOn(home, new FakeClock());
    await engine.start();
    const before = readFileSync(path, "utf8");
    expect(code(await engine.edit("r_brief001", "luna", { paused: true }).catch((e: unknown) => e))).toBe("not_found");
    expect(code(await engine.edit("r_nosuch001", "alpha", { paused: true }).catch((e: unknown) => e))).toBe("not_found");
    expect(readFileSync(path, "utf8")).toBe(before);
    engine.stop();
  });

  test("a file swapped for a link since it was loaded is refused, and the link's target is untouched", async () => {
    const home = tempHome();
    const path = write(home, "brief", "id: r_brief001\nname: Brief\ntriggers: []");
    const { engine } = engineOn(home, new FakeClock());
    await engine.start();
    const target = join(home, "elsewhere.md");
    writeFileSync(target, readFileSync(path, "utf8"));
    unlinkSync(path);
    symlinkSync(target, path);
    expect(code(await engine.edit("r_brief001", "alpha", { instructions: "Leak." }).catch((e: unknown) => e))).toBe("refused");
    expect(readFileSync(target, "utf8")).not.toContain("Leak.");
    engine.stop();
  });

  test("a webhook routine keeps its trigger and its key: the key never goes into the file", async () => {
    const home = tempHome();
    const secrets = new MemorySecretStore();
    write(home, "hook", "id: r_hookhook\nname: Hook\ntriggers:\n  - webhook: true");
    const { engine } = engineOn(home, new FakeClock(), { secrets });
    await engine.start();
    const { key } = await engine.webhook("r_hookhook");
    await engine.edit("r_hookhook", "alpha", { instructions: "Deploy.", schedule: "every 1d" });
    const text = readFileSync(routineFilePath(home, "alpha", "hook"), "utf8");
    expect(text.includes(key)).toBe(false);
    expect(text).toContain("webhook: true");
    expect((await engine.webhook("r_hookhook")).key).toBe(key);
    engine.stop();
  });

  test("a hand edit since the last scan is what gets patched: no stale copy wins, and the last write wins", async () => {
    const home = tempHome();
    const path = write(home, "brief", "id: r_brief001\nname: Brief\ntriggers:\n  - schedule: every 1h");
    const { engine } = engineOn(home, new FakeClock());
    await engine.start();
    // The user (or the bot) edits the file by hand; the engine hasn't scanned it yet.
    writeFileSync(path, readFileSync(path, "utf8").replace("Do the thing.", "Hand-written."));
    const view = await engine.edit("r_brief001", "alpha", { schedule: "every 3h" });
    expect(view.triggers[0]!.summary).toBe("every 3h");
    expect(readFileSync(path, "utf8")).toContain("Hand-written.");
    // And a hand edit after it wins in turn.
    writeFileSync(path, readFileSync(path, "utf8").replace("every 3h", "every 5h"));
    await engine.rescan();
    expect(engine.get("r_brief001")!.triggers[0]!.summary).toBe("every 5h");
    engine.stop();
  });
});

describe("routine.edit: pause and resume", () => {
  test("a paused routine doesn't fire; resumed, it fires again", async () => {
    const home = tempHome();
    const clock = new FakeClock({ start: Date.parse("2026-11-06T07:00:00Z") });
    const path = write(home, "tick", "id: r_tick0001\nname: Tick\ntriggers:\n  - schedule: every 1h");
    const { engine, bots } = engineOn(home, clock);
    await engine.start();
    clock.advance(3_600_000);
    await flush();
    expect(bots.runs).toHaveLength(1);
    expect((await engine.edit("r_tick0001", "alpha", { paused: true })).state).toBe("paused");
    expect(readFileSync(path, "utf8")).toContain("paused: true");
    clock.advance(3 * 3_600_000);
    await flush();
    expect(bots.runs).toHaveLength(1);
    expect(code(await engine.runNow("r_tick0001").catch((e: unknown) => e))).toBe("refused");
    expect((await engine.edit("r_tick0001", "alpha", { paused: false })).state).toBe("active");
    expect(readFileSync(path, "utf8")).not.toContain("paused");
    clock.advance(3_600_000);
    await flush();
    expect(bots.runs.length).toBeGreaterThanOrEqual(2);
    engine.stop();
  });
});

describe("routine.edit: a generated sequence of hand writes and edits", () => {
  test("after each step the list is what's on disk, and the id never changes", async () => {
    let seed = 0x5eed;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (let round = 0; round < 8; round++) {
      const home = tempHome();
      write(home, "r", "id: r_seqseq01\nname: Seq\ntriggers:\n  - schedule: every 1h");
      const { engine } = engineOn(home, new FakeClock());
      await engine.start();
      const fileOf = () => {
        const path = engine.get("r_seqseq01")!.file.replace("home/Studio/.moss/routines/", "");
        return join(home, "routines", path);
      };
      for (let step = 0; step < 25; step++) {
        const k = rand(5);
        const n = rand(50);
        if (k === 0) await engine.edit("r_seqseq01", "alpha", { name: `Seq ${n}` });
        else if (k === 1) await engine.edit("r_seqseq01", "alpha", { schedule: `every ${n + 1}m` });
        else if (k === 2) await engine.edit("r_seqseq01", "alpha", { paused: n % 2 === 0, instructions: `Edit ${n}.` });
        else if (k === 3) {
          // A hand write, then a scan, as the watcher would.
          const p = fileOf();
          writeFileSync(p, readFileSync(p, "utf8").replace(/^---\n[\s\S]*?\n---\n[\s\S]*$/, (t) => t.replace(/\n---\n[\s\S]*$/, `\n---\nHand ${n}.\n`)));
          await engine.rescan();
        } else {
          // A hand write the engine hasn't scanned, then an edit on top of it.
          const p = fileOf();
          writeFileSync(p, readFileSync(p, "utf8").replace(/\n---\n[\s\S]*$/, `\n---\nUnscanned ${n}.\n`));
          await engine.edit("r_seqseq01", "alpha", { schedule: `every ${n + 2}h` });
          expect(readFileSync(fileOf(), "utf8")).toContain(`Unscanned ${n}.`);
        }
        const views = engine.list("alpha");
        expect(views.map((v) => v.id)).toEqual(["r_seqseq01"]);
        const disk = parseRoutine(readFileSync(fileOf(), "utf8"), "x");
        expect(disk.ok).toBe(true);
        if (!disk.ok) continue;
        expect(disk.routine.id).toBe("r_seqseq01");
        expect(views[0]!.name).toBe(disk.routine.name);
        expect(views[0]!.state).toBe(disk.routine.paused ? "paused" : "active");
        expect(views[0]!.triggers[0]!.summary).toBe(disk.routine.triggers[0]!.type === "schedule" ? (disk.routine.triggers[0] as { spec: string }).spec : "");
        expect(readdirSync(join(home, "routines", "alpha")).filter((f) => f.endsWith(".md"))).toHaveLength(1);
      }
      engine.stop();
    }
  });
});

describe("routine.edit changes only what the patch names", () => {
  const FRONT = [
    "# Alpha's weekday brief: keep it short.",
    "id: r_three001",
    "name: \"Brief\" # shown in the panel",
    "owner-note: hand-kept, unknown to MOSS",
    "triggers:",
    "  - schedule: \"0 8 * * 1-5\" # weekdays",
    "  - webhook: true",
    "  - type: slack",
    "    channel: general",
    "missed: skip",
    "# the end of the fields",
  ];
  const TEXT = `---\n${FRONT.join("\n")}\n---\nRead my inbox.\n`;

  test("three triggers and the comments survive pause, resume, rename and new instructions, byte for byte elsewhere", async () => {
    const home = tempHome();
    const path = routineFilePath(home, "alpha", "brief");
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, TEXT);
    const { engine } = engineOn(home, new FakeClock());
    await engine.start();
    await engine.edit("r_three001", "alpha", { paused: true });
    expect(readFileSync(path, "utf8")).toBe(`---\n${FRONT.join("\n")}\npaused: true\n---\nRead my inbox.\n`);
    await engine.edit("r_three001", "alpha", { paused: false });
    expect(readFileSync(path, "utf8")).toBe(TEXT);
    await engine.edit("r_three001", "alpha", { instructions: "Read my inbox, then the calendar." });
    expect(readFileSync(path, "utf8")).toBe(TEXT.replace("Read my inbox.", "Read my inbox, then the calendar."));
    const renamed = routineFilePath(home, "alpha", "morning-brief");
    const view = await engine.edit("r_three001", "alpha", { name: "Morning brief" });
    expect(view.triggers.map((t) => t.type)).toEqual(["schedule", "webhook", "slack"]);
    expect(readFileSync(renamed, "utf8")).toBe(TEXT.replace("Read my inbox.", "Read my inbox, then the calendar.").replace('name: "Brief" # shown in the panel', 'name: "Morning brief" # shown in the panel'));
    // Its one schedule changes in place, its comment kept; the other triggers stay.
    await engine.edit("r_three001", "alpha", { schedule: "every 2h" });
    const now = readFileSync(renamed, "utf8");
    expect(now).toContain('  - schedule: "every 2h" # weekdays\n  - webhook: true\n  - type: slack\n    channel: general\n');
    expect(now).toContain("# Alpha's weekday brief: keep it short.\n");
    expect(now).toContain("owner-note: hand-kept, unknown to MOSS\n");
    expect(now).toContain("# the end of the fields\n");
    engine.stop();
  });

  test("with two schedules a schedule change can't say which it means: refused, edit the file; name, instructions and pause still change", async () => {
    const home = tempHome();
    const path = write(home, "two", "id: r_twotwo01\nname: Two\ntriggers:\n  - schedule: every 1h\n  - schedule: \"0 8 * * *\"");
    const { engine } = engineOn(home, new FakeClock());
    await engine.start();
    const before = readFileSync(path, "utf8");
    const err = await engine.edit("r_twotwo01", "alpha", { schedule: "every 3h" }).catch((e: unknown) => e);
    expect(code(err)).toBe("invalid");
    expect(String((err as Error).message)).toContain("edit the routine's file");
    expect(readFileSync(path, "utf8")).toBe(before);
    await engine.edit("r_twotwo01", "alpha", { paused: true, instructions: "Tick." });
    const view = await engine.edit("r_twotwo01", "alpha", { name: "Ticks" });
    expect(view.triggers.map((t) => t.summary)).toEqual(["every 1h", "0 8 * * *"]);
    expect(view.state).toBe("paused");
    engine.stop();
  });

  test("a generated sequence of patches: everything a patch didn't name is unchanged", () => {
    let seed = 0xbeef;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const extras = ["# a comment", "owner: someone", "level: ask", "timezone: \"Europe/London\"", "missed: run-once", "x-flag: 3 # kept"];
    const named = (line: string, p: RoutinePatch) =>
      (p.name !== undefined && /^name\s*:/.test(line)) || (p.paused !== undefined && /^paused\s*:/.test(line)) || (p.schedule !== undefined && /^\s*-\s*schedule\s*:/.test(line)) || (p.schedule !== undefined && /^timezone\s*:/.test(line)) || ((p.schedule !== undefined || p.instructions !== undefined) && /^level\s*:/.test(line));
    for (let round = 0; round < 40; round++) {
      const fm = ["id: r_gen00001", `name: "Gen ${round}"`];
      for (const e of extras) if (rand(2) === 0) fm.splice(rand(fm.length + 1), 0, e);
      fm.push("triggers:");
      const schedules = rand(3);
      for (let i = 0; i < schedules; i++) fm.push(`  - schedule: every ${i + 1}h`);
      if (rand(2) === 0) fm.push("  - webhook: true");
      if (rand(2) === 0) fm.push("  - type: linear", "    team: core");
      if (rand(3) === 0) fm.push("paused: true");
      let text = `---\n${fm.join("\n")}\n---\nDo ${round}.\n`;
      for (let step = 0; step < 12; step++) {
        const p: RoutinePatch = {};
        if (rand(3) === 0) p.name = `Gen ${round}.${step}`;
        if (rand(3) === 0) p.paused = rand(2) === 0;
        if (rand(3) === 0) p.instructions = `Do ${round}.${step}.`;
        if (rand(4) === 0) p.schedule = `every ${rand(9) + 1}m`;
        const before = parseRoutine(text, "gen");
        const out = patchRoutine(text, "gen", p);
        if (!before.ok) throw new Error("the generated file doesn't read");
        if (!out.ok) {
          // Only a schedule change on a routine with several schedules is refused.
          expect(p.schedule !== undefined && before.routine.triggers.filter((t) => t.type === "schedule").length > 1).toBe(true);
          continue;
        }
        const a = text.split("\n---\n");
        const b = out.text.split("\n---\n");
        const keep = (front: string) => front.split("\n").filter((l) => !named(l, p));
        expect(keep(b[0]!).filter((l) => !(p.schedule !== undefined && /^triggers:/.test(l)))).toEqual(keep(a[0]!).filter((l) => !(p.schedule !== undefined && /^triggers:/.test(l))));
        if (p.instructions === undefined) expect(b[1]).toBe(a[1]);
        const after = out.routine;
        expect(after.id).toBe("r_gen00001");
        expect(after.name).toBe(p.name ?? before.routine.name);
        expect(after.paused === true).toBe(p.paused ?? before.routine.paused === true);
        expect(after.level).toBe(p.schedule !== undefined || p.instructions !== undefined ? undefined : before.routine.level);
        expect(after.timezone).toBe(p.schedule !== undefined ? undefined : before.routine.timezone);
        expect(after.triggers.filter((t) => t.type !== "schedule")).toEqual(before.routine.triggers.filter((t) => t.type !== "schedule"));
        if (p.schedule === undefined) expect(JSON.stringify(after.triggers)).toBe(JSON.stringify(before.routine.triggers));
        text = out.text;
      }
    }
  });
});

describe("routine.edit: a rename", () => {
  test("never leaves two files with one id: stopped between its two steps, one file holds the routine, and the next edit carries on", async () => {
    const home = tempHome();
    const path = write(home, "brief", "id: r_brief001\nname: Brief\ntriggers: []");
    const to = routineFilePath(home, "alpha", "evening");
    const text = readFileSync(path, "utf8").replace("name: Brief", 'name: "Evening"');
    // A crash after the first step (the new text under the old name), before the rename.
    expect(() => moveRoutineFile(path, to, text, () => { throw new Error("the process died here"); })).toThrow("the process died here");
    const files = readdirSync(join(path, "..")).filter((f) => f.endsWith(".md"));
    expect(files).toEqual(["brief.md"]);
    expect(readFileSync(path, "utf8")).toContain('name: "Evening"');
    // The engine loads it as one routine (no duplicate), and an edit finishes the rename.
    const { engine } = engineOn(home, new FakeClock());
    await engine.start();
    expect(engine.list().map((v) => [v.id, v.state])).toEqual([["r_brief001", "active"]]);
    const view = await engine.edit("r_brief001", "alpha", { name: "Evening" });
    expect(view.file).toBe("home/Studio/.moss/routines/alpha/evening.md");
    expect(readdirSync(join(path, "..")).filter((f) => f.endsWith(".md"))).toEqual(["evening.md"]);
    // Stopped between the hard link and the unlink: both names are one file; the next scan keeps the new name alone.
    const half = routineFilePath(home, "alpha", "night");
    writeFileSync(routineFilePath(home, "alpha", "evening"), readFileSync(routineFilePath(home, "alpha", "evening"), "utf8").replace('name: "Evening"', 'name: "Night"'));
    linkSync(routineFilePath(home, "alpha", "evening"), half);
    await engine.rescan();
    expect(readdirSync(join(path, "..")).filter((f) => f.endsWith(".md"))).toEqual(["night.md"]);
    expect(engine.list().map((v) => [v.id, v.state, v.file])).toEqual([["r_brief001", "active", "home/Studio/.moss/routines/alpha/night.md"]]);
    // A file at the new name is never written over.
    writeFileSync(join(path, "..", "taken.md"), "not a routine\n");
    expect(() => moveRoutineFile(half, join(path, "..", "taken.md"), text)).toThrow("another file");
    // One that appears between the check and the move (here: made in the step between) is refused, not written over.
    expect(() => moveRoutineFile(half, join(path, "..", "late.md"), text, () => writeFileSync(join(path, "..", "late.md"), "someone else's\n"))).toThrow("appeared meanwhile");
    expect(readFileSync(join(path, "..", "late.md"), "utf8")).toBe("someone else's\n");
    expect(readFileSync(join(path, "..", "taken.md"), "utf8")).toBe("not a routine\n");
    engine.stop();
  });
});
