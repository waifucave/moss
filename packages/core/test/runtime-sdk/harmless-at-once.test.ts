// Ask if risky, through a whole engine: in the shell a bot and a coding session have here (Windows: PowerShell), what plainly looks runs without the reviewer
// being asked, and a command that changes something is read by it first.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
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
    // (By its long name: a runner's temp folder is given by its short one, which the list never takes for certain.)
    const work = realpathSync.native(w.work), at = join(work, "words.txt"), made = join(work, `made-by-${who}.txt`), before = reviews();
    await w.turn(id, `look-${who}`, run(windows ? `Get-Content '${at}' | Select-String whale` : `cat '${at}' | grep whale`));
    expect([who, w.results(`look-${who}`).at(-1)?.includes("blue whale"), reviews() - before]).toEqual([who, true, 0]);
    await w.turn(id, `make-${who}`, run(windows ? `Set-Content -Path '${made}' -Value done` : `sh -c "echo done > '${made}'"`));
    expect([who, existsSync(made) && readFileSync(made, "utf8").trim(), reviews() - before]).toEqual([who, "done", 1]);
  }
  expect((await app!.request("card.list", {})).cards).toEqual([]);
});
