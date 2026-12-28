// The person's form for a plugin's trigger: `routine.get` gives its values and its fields as the plugin's manifest describes them, `routine.edit` takes other
// values, and the plugin says first whether they can work. The routine's file is the truth throughout.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SESSIONS_METHODS, type Caller } from "@waifucave/moss-protocol";
import { FakeClock } from "../../contracts/fakes/clock";
import google from "../../../../../plugins/moss/plugins/google/moss.json";
import page from "../../../../../plugins/moss/plugins/trigger-page/moss.json";
import slack from "../../../../../plugins/moss/plugins/slack/moss.json";
import { RoutineEngine, routineFilePath } from "../engine";
import { routineMethods } from "../rpc";
import { routineToolDefs } from "../tool";
import { triggerForm } from "../trigger-form";

const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

async function world(triggers: string, offered: { type: string; title: string; fields?: Record<string, unknown> }[] = [...google.contributes.triggers, ...page.contributes.triggers, ...slack.contributes.triggers]) {
  const home = mkdtempSync(join(tmpdir(), "moss-trigger-form-"));
  homes.push(home);
  const path = routineFilePath(home, "alpha", "mail"), asked: Record<string, unknown>[] = [], armed: Record<string, unknown>[] = [];
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `---\nid: r_mail0001\nname: Mail\ntriggers:\n${triggers}\nthread: new # beside the chat\n---\nTell me.\n`);
  const engine = new RoutineEngine({
    home, computer: "Studio", clock: new FakeClock(), computerLevel: () => "ask-risky", watchFiles: false, userTimeZone: () => "UTC",
    bots: { has: (id: string) => id === "alpha", runSideThread: async () => { throw new Error("nothing runs here"); } },
    pluginTriggers: {
      arm: async (_t, _r, fields) => { armed.push(fields); }, disarm: async () => {}, offered: () => offered,
      check: async (_t, fields) => { asked.push(fields); if (fields["from"] === "nobody") throw new Error("Gmail can't be watched: there is nobody.");
        // (As Slack's does: an id where a name was written, and what it is called.)
        if (fields["in"] === "Ben Sample") return { fields: { ...fields, in: "U0BEN000002", names: { U0BEN000002: "Ben Sample", U0GONE00003: "Nobody's" } } };
        return {}; },
    },
  });
  await engine.start();
  const methods = routineMethods({ routines: engine }), who = { caller: { kind: "user", client: "app" } as Caller } as never, M = SESSIONS_METHODS;
  return {
    asked, armed, text: () => readFileSync(path, "utf8"), stop: () => engine.stop(),
    engine, get: () => methods[M.routineGet.name]!({ bot: "alpha", id: "r_mail0001" }, who) as Promise<{ trigger?: unknown }>,
    edit: (patch: Record<string, unknown>) => methods[M.routineEdit.name]!({ bot: "alpha", id: "r_mail0001", patch }, who),
  };
}

describe("a plugin's trigger in the person's form", () => {
  test("its values and its fields, with a name for each", async () => {
    const w = await world('  - {"type":"gmail","from":"Anna","every":"30m"}');
    expect((await w.get()).trigger).toEqual({
      type: "gmail", title: "When a mail comes in Gmail", fields: { from: "Anna", every: "30m" },
      form: [
        { key: "from", title: "From", example: "anna@example.com", max: 200 }, { key: "subject", title: "Words in the subject", max: 200 },
        { key: "label", title: "Label", max: 200 }, { key: "every", title: "Looks every", example: "15m", max: 20 },
      ],
    });
    w.stop();
    const p = await world('  - {"type":"page","url":"https://example.com/"}');
    expect((await p.get()).trigger).toMatchObject({ title: "When a web page changes", fields: { url: "https://example.com/" }, form: [{ key: "url", title: "Page", required: true }, { key: "part" }, { key: "every" }, { key: "browser", title: "Use the bot’s sign-in", example: "bot", only: "bot" }] });
    p.stop();
  });

  test("a field that takes one value or none says which, as its manifest's enum has it; one with several, or with none that is text, is a text field as before", async () => {
    const field = (more: Record<string, unknown>) => ({ type: "count", title: "At a count", fields: { type: "object", properties: { way: { type: "string", title: "Way", ...more } } } });
    for (const [more, only] of [[{ enum: ["own"] }, "own"], [{ enum: ["own", "shared"] }, undefined], [{ enum: [""] }, undefined], [{ enum: [1] }, undefined], [{}, undefined]] as const) {
      expect(triggerForm(field(more), {}).form).toEqual([{ key: "way", title: "Way", ...(only === undefined ? {} : { only }) }]);
    }
  });

  test("the bot's sign-in is turned on and off again in the page's form", async () => {
    const w = await world('  - {"type":"page","url":"https://example.com/"}');
    await w.edit({ trigger: { type: "page", fields: { browser: "bot" } } });
    expect((await w.get()).trigger).toMatchObject({ fields: { url: "https://example.com/", browser: "bot" } });
    await w.edit({ trigger: { type: "page", fields: { browser: "" } } });
    expect(w.asked).toEqual([{ url: "https://example.com/", browser: "bot" }, { url: "https://example.com/" }]);
    expect(w.text()).not.toContain("browser");
    // Its bot's own tools say it and take it as before.
    const tool = (name: string) => routineToolDefs({ routines: w.engine, level: () => "ask" } as never, { bot: "alpha" }).find((t) => t.name === name)!;
    expect(JSON.stringify(tool("CreateRoutine"))).toContain("`browser`: Set to `bot` for a page the person signed in to");
    await tool("EditRoutine").run({ id: "r_mail0001", trigger: { type: "page", url: "https://example.com/", browser: "bot" } });
    expect(w.asked.at(-1)).toEqual({ url: "https://example.com/", browser: "bot" });
    w.stop();
  });

  test("a change is asked of the plugin with all its fields, then written; the rest of the file stays", async () => {
    const w = await world('  - {"type":"gmail","from":"Anna","every":"30m","later":{"kept":true}}');
    await w.edit({ trigger: { type: "gmail", fields: { subject: " parcel ", every: "" } } });
    expect(w.asked).toEqual([{ from: "Anna", subject: "parcel", later: { kept: true } }]);
    expect(w.text()).toBe('---\nid: r_mail0001\nname: Mail\ntriggers:\n  - {"type":"gmail","from":"Anna","later":{"kept":true},"subject":"parcel"}\nthread: new # beside the chat\n---\nTell me.\n');
    expect(w.armed.at(-1)).toEqual({ from: "Anna", later: { kept: true }, subject: "parcel" });
    w.stop();
  });

  test("the plugin's no is the refusal's words, and nothing is written; nor for another type", async () => {
    const w = await world('  - {"type":"gmail","from":"Anna"}'), before = w.text();
    await expect(w.edit({ name: "Post", trigger: { type: "gmail", fields: { from: "nobody" } } })).rejects.toThrow("there is nobody");
    await expect(w.edit({ trigger: { type: "slack", fields: { in: "C0GENERAL01" } } })).rejects.toThrow("has changed meanwhile");
    expect(w.text()).toBe(before);
    w.stop();
  });

  test("an id is shown by its name, and a name that was written is kept as the id with its name beside it", async () => {
    const w = await world('  - {"type":"slack","in":"U0ANNA00001","words":"parcel","names":{"U0ANNA00001":"Anna Example"}}');
    expect((await w.get()).trigger).toMatchObject({ fields: { in: "U0ANNA00001", words: "parcel" }, names: { in: "Anna Example" } });
    // Another field changed: whom it waits for stays as it is.
    await w.edit({ trigger: { type: "slack", fields: { words: "" } } });
    expect(w.text()).toContain('  - {"type":"slack","in":"U0ANNA00001","names":{"U0ANNA00001":"Anna Example"}}\n');
    await w.edit({ trigger: { type: "slack", fields: { in: "Ben Sample" } } });
    expect(w.text()).toContain('  - {"type":"slack","in":"U0BEN000002","names":{"U0BEN000002":"Ben Sample"}}\n');
    expect(w.armed.at(-1)).toEqual({ in: "U0BEN000002", names: { U0BEN000002: "Ben Sample" } });
    expect((await w.get()).trigger).toMatchObject({ fields: { in: "U0BEN000002" }, names: { in: "Ben Sample" } });
    // Its bot reads both, and may write it back so.
    const list = routineToolDefs({ routines: w.engine, level: () => "ask" } as never, { bot: "alpha" }).find((t) => t.name === "ListRoutines")!;
    expect((await list.run({ id: "r_mail0001" }) as { text: string }).text).toContain('Its trigger: {"type":"slack","in":"Ben Sample (U0BEN000002)"}');
    expect((await list.run({}) as { text: string }).text).toContain("Ben Sample (U0BEN000002)");
    w.stop();
    // From before the names, or written by hand: the id alone, as it was.
    const old = await world('  - {"type":"slack","in":"U0ANNA00001"}');
    expect((await old.get()).trigger).not.toHaveProperty("names");
    old.stop();
  });

  test("none for a schedule, for a trigger beside others, or where the plugin isn't on", async () => {
    for (const [triggers, offered] of [["  - schedule: every 1h", undefined], ['  - schedule: every 1h\n  - {"type":"gmail","from":"Anna"}', undefined], ['  - {"type":"gmail","from":"Anna"}', []]] as const) {
      const w = await world(triggers, offered as never);
      expect((await w.get()).trigger).toBeUndefined();
      w.stop();
    }
  });
});
