// What the person types to a command they run from a reply, on Windows (agent-terminals.ts): in the tree job, beside the pseudo-console's own rows.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentTerminals } from "../../computers/agent-terminals";
import { TerminalTabs } from "../../computers/terminal-tabs";
import { waitFor } from "./world";

setDefaultTimeout(60_000);
let made: AgentTerminals | undefined;
afterEach(() => { made?.closeAll(); made = undefined; });

test.skipIf(process.platform !== "win32")("a command the person runs on Windows, with a console or without one: what they type stands there, a letter taken back too, and reaches the program whole at Enter", async () => {
  const book = new TerminalTabs();
  const t = made = new AgentTerminals({ book, inside: () => { throw new Error("not under a sandbox"); }, changed: () => {} });
  const id = await t.run({ session: "s1", command: "[Console]::Out.Write('Go on? '); $a = [Console]::In.ReadLine(); Write-Output \"got <$a>\"", cwd: realpathSync(mkdtempSync(join(tmpdir(), "moss-typed-"))), line: { seq: 7, at: 0 } });
  const text = async () => (await book.read("s1", id)).text.split("\n").slice(1).join("\n");
  const has = (words: string) => waitFor(async () => ((await text()).includes(words) ? true : undefined), words);
  await has("Go on?");
  await t.write(id, "n");
  await has("Go on? n");
  await t.write(id, "\u007f");
  await t.write(id, "y");
  await has("Go on? y");
  expect(t.of("s1")[0]!.running).toBe(true);
  await t.write(id, "\r");
  await has("got <y>");
});
