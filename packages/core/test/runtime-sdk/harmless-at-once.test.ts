// Ask if risky, through a whole engine: in the shell a bot and a coding session have here (Windows: PowerShell), what plainly looks runs without the reviewer
// being asked, and a command that changes something is read by it first.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, daemon, engine, stopEngine } from "../helpers/stand-in-engine";

setDefaultTimeout(150_000);
afterEach(stopEngine);

const windows = process.platform === "win32";
const run = (command: string) => ({ call: windows ? "PowerShell" : "Bash", input: { command } });

test("a bot's and a coding session's harmless command runs at once; the reviewer reads the one that writes, and then it runs", async () => {
  const w = await engine();
  await daemon!.mossParts.node()!.registry.setLevel("Studio", "ask-risky", { via: "terminal" });
  w.api.verdict = "safe";
  const reviews = () => w.api.asked.filter((a) => (a.body.tools ?? []).length === 0 && a.text.includes('\\"verdict\\"')).length;
  const { session } = await app!.request("agent.start", { backend: "moss-code", computer: "Studio", root: "home/Studio/work", prompt: "begin", clientMessageId: crypto.randomUUID() });
  await w.until("the session at rest", async () => (await app!.request("session.get", { id: session })).session.status === "idle");
  writeFileSync(join(w.work, "words.txt"), "blue whale\n");
  for (const [who, id] of [["bot", w.bot], ["session", session]] as const) {
    const at = join(w.work, "words.txt"), made = join(w.work, `made-by-${who}.txt`), before = reviews();
    const said = (mark: string, right: (text: string) => boolean) => { const text = w.results(mark).at(-1) ?? "no answer"; return right(text) ? "as it should" : text; };
    await w.turn(id, `look-${who}`, run(windows ? `Get-Content '${at}' | Select-String whale` : `cat '${at}' | grep whale`));
    expect([who, said(`look-${who}`, (t) => t.includes("blue whale")), reviews() - before]).toEqual([who, "as it should", 0]);
    await w.turn(id, `make-${who}`, run(windows ? `Set-Content -Path '${made}' -Value done` : `sh -c "echo done > '${made}'"`));
    expect([who, said(`make-${who}`, () => existsSync(made) && readFileSync(made, "utf8").trim() === "done"), reviews() - before]).toEqual([who, "as it should", 1]);
  }
  expect((await app!.request("card.list", {})).cards).toEqual([]);
});

test.skipIf(!windows)("the runtime refuses a Windows share back onto this environment at ask if risky", async () => {
  const w = await engine();
  await daemon!.mossParts.node()!.registry.setLevel("Studio", "ask-risky", { via: "terminal" });
  w.api.verdict = "safe";
  const share = `\\\\localhost\\${w.work[0]}$${w.work.slice(2)}`;
  writeFileSync(join(w.work, "words.txt"), "shared words\n");
  await w.turn(w.bot, "read-share", { call: "Read", input: { file_path: join(share, "words.txt") } });
  expect(w.results("read-share").at(-1)).toContain("network and device paths can't be judged by file rules on Windows");
  expect(w.results("read-share").at(-1)).not.toContain("shared words");
});

test.skipIf(!windows)("a Windows bot's PowerShell uses the person's share and mapped drive after review at ask if risky", async () => {
  const w = await engine();
  await daemon!.mossParts.node()!.registry.setLevel("Studio", "ask-risky", { via: "terminal" });
  w.api.verdict = "safe";
  const share = `\\\\localhost\\${w.work[0]}$${w.work.slice(2)}`;
  const drive = ["Z:", "Y:", "X:", "W:", "V:"].find((d) => !existsSync(d + "\\"));
  if (!drive) throw new Error("No free drive letter for the shared folder.");
  const net = (...args: string[]) => Bun.spawnSync(["net", "use", drive, ...args], { stdin: "ignore", timeout: 60_000 }).exitCode;
  expect(net(share, "/persistent:no")).toBe(0);
  const reviews = () => w.api.asked.filter((a) => (a.body.tools ?? []).length === 0 && a.text.includes('\\"verdict\\"')).length;
  const before = reviews();
  try {
    await w.turn(w.bot, "write-share", run(`Set-Content -LiteralPath '${join(share, "written.txt")}' -Value shared; Get-Content -LiteralPath '${drive}\\written.txt'`));
    expect(reviews() - before).toBe(1);
    expect(readFileSync(join(w.work, "written.txt"), "utf8").trim()).toBe("shared");
    expect(w.results("write-share").at(-1)).toContain("shared");
    expect((await app!.request("card.list", {})).cards).toEqual([]);
  } finally { expect(net("/delete", "/y")).toBe(0); }
});

test("a bot keeps the share and drive names in its own memory through a restart", async () => {
  const w = await engine();
  await daemon!.mossParts.node()!.registry.setLevel("Studio", "ask-risky", { via: "terminal" });
  w.api.verdict = "safe";
  const file_path = "home/memory/shared-work.md", text = "Reports are on \\\\storage\\reports or R:\\ in Studio.";
  await w.turn(w.bot, "remember-location", { call: "Write", input: { file_path, content: text } });
  await w.again();
  await w.turn(w.bot, "recall-location", { call: "Read", input: { file_path } });
  expect(w.results("recall-location").at(-1)).toContain(text);
  expect((await app!.request("card.list", {})).cards).toEqual([]);
});

test.skipIf(!windows)("an absent drive needs reconnecting, not a folder grant", async () => {
  const w = await engine();
  await daemon!.mossParts.node()!.registry.setLevel("Studio", "ask-risky", { via: "terminal" });
  const drive = ["Z:", "Y:", "X:", "W:", "V:"].find((d) => !existsSync(d + "\\"));
  if (!drive) throw new Error("No free drive letter for the test.");
  await w.turn(w.bot, "absent-drive", { call: "Glossary", input: { load: "RequestAccess" } }, { call: "RequestAccess", input: { folder: drive + "\\reports", why: "Check the reports" } });
  expect(w.results("absent-drive").at(-1)).toContain("File Explorer");
  expect((await app!.request("card.list", {})).cards).toEqual([]);
});

test.skipIf(!windows)("a Windows where the sandbox was never set up: a coding session lowered to ask is told which button to press and that raising the level goes on too; raised again it works", async () => {
  const w = await engine();
  await daemon!.mossParts.node()!.registry.setLevel("Studio", "automatic", { via: "terminal" });
  const { session: id } = await app!.request("agent.start", { backend: "moss-code", computer: "Studio", root: "home/Studio/work", prompt: "begin", clientMessageId: crypto.randomUUID() });
  const ends = async () => (await w.events(id)).filter((e) => e.type === "turn_completed").length;
  await w.until("its first turn's end", async () => (await ends()) === 1);
  const file = join(w.work, "made.txt");
  await app!.request("session.setLevel", { id, level: "ask" });
  const from = (await w.events(id)).length;
  await w.ask(id, "make-lowered");
  await w.until("the answer", async () => (await ends()) === 2);
  const told = JSON.stringify((await w.events(id)).slice(from));
  expect([told.includes("press the setup button") && told.includes("Or raise the level") ? "both ways on" : told, existsSync(file)]).toEqual(["both ways on", false]);
  await app!.request("session.setLevel", { id, level: "automatic", confirmed: true });
  await w.turn(id, "make-raised", run(`Set-Content -Path '${file}' -Value done`));
  expect(existsSync(file)).toBe(true);
});
