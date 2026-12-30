// `moss settings` (G1): reads and changes the one settings list; asks before a raise to Fully automatic on another
// environment; never takes a key from the command line.
import { describe, expect, test } from "bun:test";
import type { SettingsComputerList } from "@waifucave/moss-protocol";
import { runSettings } from "../src/settings-list-cli";

const level = (computer: string, change: "yes" | "confirm") => ({
  id: "computer.level", section: "levels", title: `${computer}'s level`, apps: ["moss", "moss-code"], kind: "choice", belongs: "computer", change, asOf: 1,
  value: "ask-risky", choices: [{ value: "ask-risky", title: "Ask if risky" }, { value: "automatic", title: "Fully automatic", confirm: true }],
});
const start = { ...level("Studio", "yes"), id: "coding.startLevel", title: "New coding sessions start at", choices: [
  { value: "read-only", title: "Read only" }, { value: "ask", title: "Ask before every action" },
  { value: "ask-risky", title: "Ask before risky actions" }, { value: "accept-edits", title: "Ask before risky actions, edits allowed", confirm: true },
  { value: "automatic", title: "Fully automatic", confirm: true },
] };
const key = { id: "key:moss/model-anthropic#0", section: "keys", title: "Anthropic key", apps: ["moss", "moss-code"], kind: "secret", set: true, belongs: "person", change: "yes", asOf: 1 };
const lists: SettingsComputerList[] = [
  { computer: "Studio", device: "a".repeat(32), self: true, online: true, asOf: 1, entries: [level("Studio", "yes"), start, key] as never },
  { computer: "Beta", device: "b".repeat(32), self: false, online: true, asOf: 1, entries: [level("Beta", "confirm"), { ...start, change: "confirm" }] as never },
];

function fake(o: { yes?: boolean } = {}) {
  const sent: { method: string; params: Record<string, unknown> }[] = [];
  const asked: string[] = [];
  const call = async (method: string, params: unknown) => {
    const p = params as Record<string, unknown>;
    sent.push({ method, params: p });
    if (method === "settings.list") return { computers: p.computer === undefined ? lists : lists.filter((c) => c.computer === p.computer) };
    if (method === "settings.set") {
      const c = lists.find((x) => x.computer === p.computer)!;
      const e = c.entries.find((x) => x.id === p.id)!;
      return { applied: true, entry: { ...e, ...(e.kind === "secret" ? { set: p.value !== null } : { value: p.value }) } };
    }
    if (method === "settings.choices" && p.list === "telemetry.preview") return { choices: [{ value: "0", title: "[" }, { value: "1", title: "]" }] };
    if (method === "settings.choices" && p.list === "voices") return { reset: true, choices: [{ value: "default", title: "Recording" }] };
    if (method === "settings.choices") return { choices: [{ value: "anthropic/claude-x", title: "Claude X" }] };
    throw new Error(method);
  };
  const io = { ask: async (q: string) => { asked.push(q); return o.yes === true; }, readKey: async () => "sk-dummy123\n" };
  return { sent, asked, run: (argv: string[]) => runSettings(argv, call, io) };
}

describe("moss settings", () => {
  test("the coding default has all five choices, separately from the bot level", async () => {
    const f = fake({ yes: true });
    expect(await f.run(["get", "coding.startLevel"])).toContain("New coding sessions start at");
    for (const choice of start.choices) expect(await f.run(["set", start.id, choice.value])).toContain(choice.title);
    await expect(f.run(["set", "computer.level", "ask"])).rejects.toThrow("takes one of");
    await f.run(["set", start.id, "accept-edits", "--on", "Beta"]);
    expect(f.asked[0]).toContain("edits allowed");
    expect(f.asked[0]).not.toContain("without asking");
  });

  test("the telemetry preview prints the exact JSON", async () => {
    expect(await fake().run(["choices", "telemetry.preview"])).toBe("[]");
  });

  test("list shows every environment's entries; a key only as set", async () => {
    const f = fake();
    const out = await f.run([]);
    expect(out).toContain("Studio (this environment)");
    expect(out).toContain("computer.level  Beta's level: Ask if risky (ask-risky)  [asks]");
    expect(out).toContain("Anthropic key: (set)");
    expect(out.replaceAll("computer.level", "")).not.toMatch(/\bcomputers?\b/i); // the id is a wire name
  });

  test("set on this environment raises to Fully automatic without asking", async () => {
    const f = fake();
    expect(await f.run(["set", "computer.level", "automatic"])).toBe("Studio's level: Fully automatic (automatic)");
    expect(f.asked).toEqual([]);
    expect(f.sent.at(-1)).toEqual({ method: "settings.set", params: { computer: "Studio", id: "computer.level", value: "automatic" } });
  });

  test("set on another environment asks first, then sends confirmed", async () => {
    const f = fake({ yes: true });
    await f.run(["set", "computer.level", "automatic", "--on", "Beta"]);
    expect(f.asked.length).toBe(1);
    expect(f.asked[0]).toContain("without asking");
    expect(f.asked[0]).not.toMatch(/\bcomputers?\b/i);
    expect(f.sent.at(-1)).toEqual({ method: "settings.set", params: { computer: "Beta", id: "computer.level", value: "automatic", confirmed: true } });
  });

  test("a no leaves it as it is, and nothing is sent", async () => {
    const f = fake({ yes: false });
    // Rejected: the command exits 1, so a script with no terminal to answer in doesn't take it for done.
    await expect(f.run(["set", "computer.level", "Fully automatic", "--on", "Beta"])).rejects.toThrow("Nothing changed.");
    expect(f.sent.some((s) => s.method === "settings.set")).toBe(false);
  });

  test("lowering on another environment needs no question", async () => {
    const f = fake();
    await f.run(["set", "computer.level", "ask-risky", "--on", "Beta"]);
    expect(f.asked).toEqual([]);
  });

  test("a key is read when asked, never from the command line", async () => {
    const f = fake();
    await expect(f.run(["set", key.id, "sk-typed"])).rejects.toThrow("Type the key when asked");
    expect(f.sent.some((s) => s.method === "settings.set")).toBe(false);
    expect(await f.run(["set", key.id])).toBe("Anthropic key: (set)");
    expect(f.sent.at(-1)!.params.value).toBe("sk-dummy123");
  });

  test("choices lists a long list from its environment", async () => {
    const f = fake();
    expect(await f.run(["choices", "voices"])).toBe("none  Use default\ndefault  Recording");
    expect(await f.run(["choices", "models"])).toBe("anthropic/claude-x  Claude X");
  });

  test("an unknown verb or a value outside the choices is refused", async () => {
    const f = fake();
    await expect(f.run(["frob"])).rejects.toThrow("usage: moss settings");
    await expect(f.run(["set", "computer.level", "purple"])).rejects.toThrow("takes one of");
  });
});
