// The local model for real, on a GitHub runner (`.github/workflows/local-model.yml`): MOSS's engine from source on a throwaway home with
// nothing set up, the pinned engine staged as a build stages it (scripts/local-model.ts), the model fetched from its release as the engine fetches it
// for a person, paused on the way and gone on with, and a person's messages sent as an
// app sends them. What comes back is judged by a plain check, and the times and sizes are printed as one JSON line.
//
//   bun scripts/ci/local-model-e2e.ts <app's resources folder>
//
// On a runner only: it starts the model. Never on a person's computer.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { modelsRoot } from "../../packages/core/src/local-model/where";
import { cpus, totalmem } from "node:os";
import { join } from "node:path";
import { folderBytes } from "../local-model";
import { check, dir, engineMemory, failures, home, prove, request, say, userHome, type Said } from "./local-model-harness";

/** What the engine said of the bot's runtime: whether its conversation with the model began anew. */
const log: string[] = [];
const error = console.error;
console.error = (...said: unknown[]) => { log.push(said.join(" ")); error(...said); };
const beginnings = (): string[] => log.flatMap((l) => /bot driver \S+: reopening: (.+)/.exec(l)?.[1] ?? []);
const begunAnew = (): number => beginnings().length;

/** Each message to the bot: how often its line said that the model is being loaded, and how often the model really was. */
const loads: [said: number, loaded: number][] = [];
const loaded = (): number => log.filter((l) => l.includes("the local model is ready")).length;
const tell = async (...message: Parameters<typeof say>): Promise<Said> => {
  const before = loaded(), said = await say(...message);
  loads.push([said.loading, loaded() - before]);
  return said;
};

/** The one line in Settings: where the model's files stand, in its words. */
const line = async (): Promise<string> => {
  const row = (await request("settings.list", {})).computers.find((c: { self: boolean }) => c.self)?.entries.find((e: { id: string }) => e.id === "model.localFiles") as { value: string; choices: { value: string; title: string }[] } | undefined;
  return row?.choices.find((c) => c.value === row.value)?.title ?? "";
};
const percent = (text: string): number => Number(/(\d+)% of/.exec(text)?.[1] ?? 0);
const waitFor = async (what: () => Promise<boolean>, ms: number): Promise<boolean> => { for (const until = Date.now() + ms; Date.now() < until; await Bun.sleep(200)) if (await what()) return true; return false; };

/** The model, from its release on GitHub, as a person has it fetched. */
async function bring(): Promise<void> {
  const early = await request("setup.state", {});
  check("nothing promises the model before it is here", early.localModel === undefined && /isn't on this environment yet/.test(early.localNotHere ?? ""), early);
  await waitFor(async () => (await line()) !== "", 60_000);
  check("Settings says it comes by itself", (await line()) === "Starts by itself in a few minutes", await line());
  const at = performance.now();
  const set = (value: string) => request("settings.set", { computer: "Studio", id: "model.localFiles", value });
  await set("on");
  check("it is on its way", await waitFor(async () => percent(await line()) >= 5, 300_000), await line());
  await set("paused");
  const paused = await line();
  check("paused on the way", /^Paused, \d+% of 1\.2 GB$/.test(paused), paused);
  await set("on");
  check("it goes on where it was", await waitFor(async () => /^Downloading/.test(await line()), 60_000) && percent(await line()) >= percent(paused), [paused, await line()]);
  check("it is here", await waitFor(async () => (await line()) === "On this environment, 1.2 GB", 900_000), await line());
  const [folder] = readdirSync(modelsRoot(home));
  console.log(`     fetched and checked in ${Math.round((performance.now() - at) / 1000)} s: ${readdirSync(join(modelsRoot(home), folder!)).join(", ")}`);
}

await prove(async () => {
  await bring();
  const state = await request("setup.state", {});
  const model = state.localModel as { model: string; name: string } | undefined;
  check("the engine says this computer has a local model", model !== undefined, state);
  check("nothing is set up", state.ready === false && state.default === undefined, state);
  const { bots } = await request("bot.list", {});
  const bot = bots[0].mainSession as string;
  await request("session.attach", { id: bot });

  const cold = await tell(bot, "Hello! Who are you, in one sentence?");
  check("a bot answers", cold.text.length > 0 && cold.error === undefined, cold);
  const fact = await tell(bot, "What is the capital of Australia? One word.");
  check("a fact", /canberra/i.test(fact.text), fact);
  const read = await tell(bot, `What is on my shopping list? It is in ${join(userHome, "notes", "shopping.txt")}`);
  check("reads a file and says what is in it", read.tools.some((t) => t.toLowerCase() === "read") && /milk/i.test(read.text) && /coffee/i.test(read.text), read);
  const thread = await tell(bot, "How many things were on that list?");
  check("follows the conversation", /\b(4|four)\b/i.test(thread.text), thread);
  const picture = readFileSync(join(import.meta.dir, "..", "..", "packages", "core", "test", "local-model", "note.png"));
  const { path } = await request("session.stageImage", { id: bot, mediaType: "image/png", dataBase64: picture.toString("base64") });
  const before = begunAnew();
  const seen = await tell(bot, "What does the note in this picture say? [Image #1]", [{ n: 1, path }]);
  check("reads a short text in a picture", /thursday/i.test(seen.text), seen);
  check("the first picture a person sends doesn't begin the conversation anew", begunAnew() === before, log.slice(-20));
  // As after a start of the engine, or without internet: the model knows the conversation from its last messages. The person keeping a folder from
  // the bots does it, at every level and on every system. (A new folder in MOSS's home did it while every bot worked in a sandbox.)
  await request("reads.deny", { rule: "~/Private" });
  const again = await tell(bot, "When is the meeting in this picture? [Image #1]", [{ n: 1, path }]);
  const by = beginnings().slice(before);
  console.log(`     the conversation began anew by: ${by.join("; ") || "nothing, it went on"}`);
  // Of its own row, so a red one says which it was: the way to a new beginning is gone (the product changed: find another), or the picture isn't read.
  const anew = by.some((why) => /read rules changed/.test(why));
  check("a folder the person keeps from the bots begins the conversation anew", anew, by);
  check("reads a picture in a conversation begun anew", anew && /15[:.]30|3[:.]30/.test(again.text), { begunAnew: by, ...again });
  const what = await tell(bot, "What does the note in this picture say? [Image #1]", [{ n: 1, path }]);
  check("and the one after it", /thursday/i.test(what.text), what);
  const memoryMb = engineMemory();

  const code = await request("agent.start", { backend: "moss-code", computer: "Studio", root: "home/Studio/notes", prompt: "List the files in this folder." }).then((r) => r.session as string, (err: Error) => err);
  let agent: Said | undefined;
  if (typeof code === "string") {
    await request("session.attach", { id: code });
    const until = Date.now() + 240_000;
    const done = async () => (await request("session.history", { id: code, limit: 200 })).events as { type: string; text?: string }[];
    while (Date.now() < until && !(await done()).some((e) => e.type === "turn_completed")) await Bun.sleep(200);
    const all = await done();
    const text = all.filter((e) => e.type === "assistant_message").map((e) => e.text).join("\n");
    console.log(`     MOSS's agent: ${text.replaceAll("\n", " ").slice(0, 300)}`);
    // On Windows too, with nothing set up first: at the level a session starts at, its commands need no sandbox. (Where a level has one, a Windows without it
    // says what to set up: packages/core/src/agents/tests/no-sandbox-here.test.ts.) A turn that hasn't ended says how far it came.
    const last = all.at(-1);
    check("MOSS's agent answers in a folder", /shopping/i.test(text) && all.some((e) => e.type === "turn_completed"),
      { said: text.slice(-160), came: all.map((e) => e.type).slice(-12).join(" "), last: last?.text?.slice(0, 120) });
  } else check("MOSS's agent starts", false, code.message);

  const notes = [cold, fact, read, thread, seen, again, what].map((s) => s.notes.length);
  check("nothing is said about a connection", notes.every((n) => n === 0), notes);
  const kept = existsSync(join(home, "settings.json")) ? (JSON.parse(readFileSync(join(home, "settings.json"), "utf8")) as { provider?: { model?: string } }).provider?.model : undefined;
  check("the settings name no model until the person picks one", kept === undefined, kept);
  const listed = (await request("models.list", {})).default as string | undefined;
  check("the default shown", listed === model?.model, listed);

  // Coming back to a long chat: the engine let go, what it had read kept, and the next message answered without reading it again.
  const long = await tell(bot, `Here is my log. The code word is walnut.\n${"The harbour keeper wrote down the wind, the tide and the names of the boats that came in before the rain. ".repeat(200)}\nSay only: read.`);
  const letGo = async (): Promise<boolean> => { for (let i = 0; i < 300 && engineMemory() !== undefined; i++) await Bun.sleep(200); return engineMemory() === undefined; };
  check("the engine is let go", await letGo());
  const readingDir = join(home, "sessions-runtime", "local-model");
  const keptFiles = (): string[] => (existsSync(readingDir) ? readdirSync(readingDir).flatMap((d) => readdirSync(join(readingDir, d)).map((f) => join(readingDir, d, f))) : []);
  check("what was read of the chat is kept", keptFiles().some((f) => f.endsWith(`${bot}.kv`)), keptFiles());
  if (process.platform !== "win32") check("for this account alone", [readingDir, ...keptFiles()].every((f) => (statSync(f).mode & 0o077) === 0), keptFiles());
  const comeBack = await tell(bot, "What is the code word in my log?");
  check("the chat goes on as it was", /walnut/i.test(comeBack.text), comeBack);
  check("without being read again", comeBack.firstMs < long.firstMs / 2, { read: long.firstMs, back: comeBack.firstMs });
  check("its line says that the model is being loaded when it is, once, and never of a loaded one", loads[0]![0] === 1 && comeBack.loading === 1 && loads.every(([said, real]) => said === real), loads);
  await letGo();
  // A session's deletion asks the person with a card, so the row for it is a test (`test/local-model/local-model.test.ts`).
  if (typeof code === "string") check("the agent's session is kept too", keptFiles().some((f) => f.endsWith(`${code}.kv`)), keptFiles());
  await request("settings.set", { computer: "Studio", id: "model.local", value: false });
  for (let i = 0; i < 50 && existsSync(readingDir); i++) await Bun.sleep(100);
  check("turned off, nothing of it stays", !existsSync(readingDir), keptFiles());
  console.log(JSON.stringify({
    longFirstMs: long.firstMs, comeBackFirstMs: comeBack.firstMs,
    model: model?.model, target: `${process.platform}-${process.arch}`, processors: cpus().length, totalGb: Math.round(totalmem() / 2 ** 30),
    coldFirstMs: cold.firstMs, nextFirstMs: fact.firstMs, readFileMs: read.ms, pictureFirstMs: seen.firstMs, engineMemoryMb: memoryMb, stagedMb: Math.round(folderBytes(dir) / 1_048_576), failures,
  }));
});
