import { expect, test } from "bun:test";
import { join } from "node:path";
import stringWidth from "string-width";
import { helpAsked, mainUsage, usageEntries } from "../src/usage";
import { runCli } from "./helpers/run-cli";

const JAPANESE = /[\u3040-\u30ff\u4e00-\u9fff]/;

async function spoken(language: string): Promise<Record<string, string>> {
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, "helpers", "spoken.ts")], { env: { ...process.env, MOSS_LANG: language }, stdout: "pipe", stderr: "inherit" });
  return JSON.parse(await new Response(proc.stdout).text()) as Record<string, string>;
}

test("each command group speaks Japanese under MOSS_LANG=ja, and English otherwise", async () => {
  const [ja, en] = await Promise.all([spoken("ja"), spoken("en")]);
  expect(Object.keys(ja)).toEqual(Object.keys(en));
  // Lines that aren't the engine's own whole sentence stay as they are.
  const stays = ["a card in the bot's words", "a card of a bot named like a sentence", "lines that aren't the engine's"];
  expect(Object.keys(ja).filter((g) => !JAPANESE.test(ja[g]!))).toEqual(stays);
  // The one group with Japanese titles of its own.
  expect(Object.keys(en).filter((g) => g !== "agents" && JAPANESE.test(en[g]!))).toEqual([]);
  // What a person types to confirm is the same in both, and named in both.
  for (const said of [ja, en]) {
    expect(said.delete).toContain("DELETE");
    expect(said.erase).toContain("ERASE");
    expect(said.erase).toContain("/home/x/.moss");
    // The one that goes, by name and id; the one that doesn't, too.
    expect(said["delete a bot"]).toMatch(/Moon[^\n]*luna[^\n]*\n[^\n]*Luna[^\n]*b2/);
  }
  // Every line of what the engine's code says is Japanese, a line that only names files aside.
  for (const g of ["erase", "quarantine", "doctor", "cards of the chat"]) expect([g, ja[g]!.split("\n").filter((l) => /[a-z]{3}/i.test(l) && !JAPANESE.test(l))]).toEqual([g, []]);
  for (const g of stays) expect(ja[g]).toBe(en[g]!);
  expect(ja["a card of a bot named like a sentence"]).toContain("wants to delete this file on Beta.");
  expect(ja["cards of the chat"]).toContain("未検証のCodexを開始しますか？");
  expect(ja.pairing).toContain("相手のデバイスにこのペアリングが表示されていません");
  expect(ja.pairing).toContain("相手のデバイスがペアリングをキャンセルしました");
  expect(en.pairing).toContain("the other device cancelled");
  expect(ja.pairing).toContain("相手のデバイスがペアリングを拒否しました");
  expect(ja.pairing).toContain("ディスクの状態を確認してください");
  expect(ja.pairing).toContain("「Studio」を削除");
  expect(ja.settings).toContain("外観");
  // A bot named like a title of the settings keeps its name.
  expect(ja.settings).toContain("bot:look.name  Appearance: name:");
  // A plugin's own title is shown as it wrote it, and a value typed by its English title is taken.
  expect(ja.settings).toContain("plugin:someone/weather.look  Appearance:");
  expect(ja.settings).toContain("(light)");
  // A column starts at the same place under a full-width title and a plain one.
  for (const said of [ja, en]) {
    const rows = said.agents!.split("\n").filter((l) => /^active /.test(l));
    expect(rows.map((l) => stringWidth(l.slice(0, l.lastIndexOf("  s"))))).toEqual([rows[0]!, rows[0]!].map((l) => stringWidth(l.slice(0, l.lastIndexOf("  s")))));
  }
}, 60_000);

test("a command run in Japanese: its help, its refusals and its exit codes", async () => {
  const both = async (args: string[], home?: string) => {
    const [ja, en] = await Promise.all(["ja", "en"].map((l) => runCli(args, { env: { MOSS_LANG: l }, ...(home === undefined ? {} : { home }) })));
    return { ja: ja!, en: en! };
  };
  const wrong: string[] = [];
  for (const args of [["--help"], ["status", "--help"], ["trust", "--help"], ["device"], ["sessions"], ["status"], ["statsu"], ["send"], ["settings"], ["login"], ["code"], ["task", "status", "x"]]) {
    const { ja, en } = await both(args);
    if (ja.code !== en.code || (ja.out === "") !== (en.out === "") || !JAPANESE.test(ja.out + ja.err) || JAPANESE.test(en.out + en.err)) wrong.push(`${args.join(" ")}: ${ja.code} ${en.code} ${(ja.out + ja.err).slice(0, 80)}`);
  }
  expect(wrong).toEqual([]);
}, 120_000);

test("what other programs read is the same in every language", async () => {
  for (const args of [["--version"], ["autostart", "start"], ["daemon", "start"], ["engine"], ["task", "status", "x", "--json"], ["task", "start", "--json"], ["mcp", "serve", "x"], ["-p", "hello"]]) {
    const home = (await runCli(["--version"])).home;
    const [ja, en] = [await runCli(args, { home, env: { MOSS_LANG: "ja" } }), await runCli(args, { home, env: { MOSS_LANG: "en" } })];
    expect([args.join(" "), ja.code, ja.out, ja.err]).toEqual([args.join(" "), en.code, en.out, en.err]);
  }
}, 120_000);

test("the commands that have help are the same in both languages: their syntax is not translated", async () => {
  const code = `import { mainUsage } from ${JSON.stringify(join(import.meta.dir, "..", "src", "usage.ts"))}; process.stdout.write(mainUsage("1.0.0"))`;
  const ja = await new Response(Bun.spawn([process.execPath, "-e", code], { env: { ...process.env, MOSS_LANG: "ja" }, stdout: "pipe" }).stdout).text();
  expect(ja).toMatch(JAPANESE);
  const syntax = (l: string) => l.split(/ {2,}/).filter((p) => p !== "")[0];
  expect(ja.split("\n").slice(1).map(syntax)).toEqual(mainUsage("1.0.0").split("\n").slice(1).map(syntax));
  for (const c of ["status", "routines", "erase", "task", "device"]) {
    expect(helpAsked([c, "--help"])).toBe(c !== "task");
    expect(usageEntries(ja, c)).toHaveLength(usageEntries(mainUsage("1.0.0"), c).length);
  }
});
