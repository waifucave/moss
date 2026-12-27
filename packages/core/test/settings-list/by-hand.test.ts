// The person's own doors beside the settings list: the files bots and coding sessions may not read, and the saved secrets.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { MemorySecretStore } from "../../src/contracts/fakes/secret-store";
import { readRuleMethods, readRuleOf, readRules, setReadRule } from "../../src/settings-list/reads";
import { SecretPrompts } from "../../src/settings-list/secret-prompts";
import { livePersonReads } from "../../src/fence/person-reads-live";

const app = { caller: { kind: "user", client: "app" } } as const;
const bot = { caller: { kind: "session", session: "s_pip", bot: "pip" } } as never;

describe("private files", () => {
  test("a folder typed by its path covers everything in it, a file is itself, and a pattern or a rule stays as written", async () => {
    const user = mkdtempSync(join(tmpdir(), "reads-user-"));
    mkdirSync(join(user, "Private"));
    writeFileSync(join(user, "taxes.pdf"), "x");
    expect(await readRuleOf("~/Private", user)).toBe("Read(~/Private/**)");
    expect(await readRuleOf(" ~/Private/ ", user)).toBe("Read(~/Private/**)");
    expect(await readRuleOf("~/taxes.pdf", user)).toBe("Read(~/taxes.pdf)");
    expect(await readRuleOf("~/Later/", user)).toBe("Read(~/Later/**)");
    expect(await readRuleOf("~/Work/*.pem", user)).toBe("Read(~/Work/*.pem)");
    expect(await readRuleOf("Read(~/x)", user)).toBe("Read(~/x)");
    expect(await readRuleOf("\\\\storage\\team\\private\\**", user, "win32")).toBe("Read(//UNC/storage/team/private/**)");
    expect(await readRuleOf("//storage/team/notes/*.txt", user, "win32")).toBe("Read(//UNC/storage/team/notes/*.txt)");
    expect(await readRuleOf("Z:\\private\\**", user, "win32")).toBe("Read(//Z:/private/**)");
    if (process.platform !== "win32") expect(await readRuleOf("/opt/keys/", user)).toBe("Read(//opt/keys/**)");
    await expect(readRuleOf("Private", user)).rejects.toThrow("Type a folder or file, like ~/Private");
  });

  test("the person adds and removes one from Settings; other rules stay, and the engine holds what was added", async () => {
    const home = mkdtempSync(join(tmpdir(), "reads-home-"));
    const user = mkdtempSync(join(tmpdir(), "reads-user-"));
    mkdirSync(join(user, "Private"));
    mkdirSync(join(home, "sdk"));
    writeFileSync(join(home, "sdk", "settings.json"), JSON.stringify({ permissions: { deny: ["Bash(rm:*)", "Read(~/old.txt)"] } }));
    let changes = 0;
    const m = readRuleMethods({ home, userHome: user, changed: () => changes++ });
    expect(await m["reads.list"]!({}, app)).toEqual({ rules: ["Read(~/old.txt)"] });
    expect(await m["reads.deny"]!({ rule: "~/Private" }, app)).toEqual({ rules: ["Read(~/old.txt)", "Read(~/Private/**)"] });
    const held = livePersonReads({ mossHome: home, userHome: user, tell() {} })();
    expect(held.held.map((h) => h.rule)).toEqual(["Read(~/old.txt)", "Read(~/Private/**)"]);
    expect(await m["reads.remove"]!({ rule: "Read(~/old.txt)" }, app)).toEqual({ rules: ["Read(~/Private/**)"] });
    expect(JSON.parse(readFileSync(join(home, "sdk", "settings.json"), "utf8")).permissions.deny).toEqual(["Bash(rm:*)", "Read(~/Private/**)"]);
    expect(changes).toBe(2);
    await expect(m["reads.remove"]!({ rule: "Read(~/Private/**)" }, bot)).rejects.toThrow("only the user");
    // The same list MOSS's tools read and write.
    setReadRule(home, "Read(~/b)", true);
    expect(readRules(home)).toEqual(["Read(~/Private/**)", "Read(~/b)"]);
  });
});

test("saved secrets: the person adds, replaces and removes one in Settings; no answer holds a value", async () => {
  const store = new MemorySecretStore();
  let changes = 0;
  const m = new SecretPrompts(store, () => {}).methods(() => true, () => changes++);
  const value = crypto.randomUUID();
  const answers = [
    await m["secret.save"]!({ name: "calendar", purpose: "Read the calendar", value }, app),
    await m["secret.save"]!({ name: "calendar", purpose: "Read and write it", value: `${value}2` }, app),
    await m["secret.saved"]!({}, app),
  ];
  expect(answers[2]).toEqual({ secrets: [{ name: "calendar", purpose: "Read and write it", lastUsedHere: null }] });
  expect(JSON.stringify(answers).includes(value)).toBe(false);
  expect(await m["secret.remove"]!({ name: "calendar" }, app)).toEqual({ secrets: [] });
  expect(changes).toBe(3);
});

test("saved secrets from a phone: a paired one adds, lists and removes as Settings does; one that isn't paired any more is refused", async () => {
  const phone = { caller: { kind: "user", client: "ios", device: "phone" } } as const;
  const value = crypto.randomUUID();
  let paired = true;
  const m = new SecretPrompts(new MemorySecretStore(), () => {}).methods((device) => paired && device === "phone");
  const saved = await m["secret.save"]!({ name: "calendar", purpose: "Read the calendar", value }, phone);
  expect(saved).toEqual({ secrets: [{ name: "calendar", purpose: "Read the calendar", lastUsedHere: null }] });
  expect(JSON.stringify(saved).includes(value)).toBe(false);
  expect(await m["secret.remove"]!({ name: "calendar" }, phone)).toEqual({ secrets: [] });
  paired = false;
  await expect(m["secret.saved"]!({}, phone)).rejects.toThrow("isn't paired");
});
