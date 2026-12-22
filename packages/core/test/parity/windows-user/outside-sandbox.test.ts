// Parity rows for a command a bot's person approved to run outside the sandbox, on Windows, as a STANDARD user (the parity workflow's
// "windows (standard user)" job; off Windows they skip). The command runs as the person, as on a Mac and on Linux, so it reaches what
// the person's own account reaches: here their saved Git login in Windows Credential Manager. The entry is made up for the row (host
// l13-row.invalid, a random password), stored by this process, removed at the end, and every line printed is true or false.
// There is no sandbox set up in this job, so the rows for a command INSIDE the sandbox are in fence/win-fenced.e2e.test.ts.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Card } from "@waifucave/moss-protocol";
import { MossApprovalBroker } from "../../../src/approvals/broker";
import { botApprovalCheck } from "../../../src/approvals/bot-check";
import { FakeClock } from "../../../src/contracts/fakes/clock";
import { MossFence } from "../../../src/fence/fence";
import { fencedSpawner } from "../../../src/fence/fenced-process";
import { windowsShellTools } from "../../../src/fence/win-shell-tools";
import type { BotSessionContext } from "../../../src/bots/service";
import type { CanUseTool } from "@waifucave/clover-agent-sdk";
import { answerOf, askCommand, dummyEntry, personFinds, removeEntry, storeEntry } from "../../helpers/git-credential-row";

const win = process.platform === "win32";
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const temp = (p: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), p))); temps.push(d); return d; };

describe.skipIf(!win)("a command the person approved to run outside the sandbox, as a standard user", () => {
  test("an approved outside-the-sandbox command reaches the person's Git Credential Manager entry", async () => {
    const entry = dummyEntry();
    const home = process.env.USERPROFILE ?? "C:\\Users\\nobody";
    const work = temp("l13-escape-work-");
    const moss = temp("l13-escape-moss-");
    const fence = new MossFence({ home, mossHome: moss });
    const caller = { kind: "session", sessionId: "l13-escape", sessionKind: "bot", bot: "alpha" } as never;
    const bash = windowsShellTools({
      spawner: fencedSpawner({ fence }), caller, kind: "bot", cwd: () => work, sandbox: () => ({ filesystem: { allowWrite: [work], denyWrite: [], denyRead: [] } }),
      userHome: home, temp: fence.temp, mossHome: moss,
    }).find((t) => t.name === "Bash")!;
    try {
      const stored = storeEntry(entry);
      const person = stored && personFinds(entry);
      const r = await bash.run({ command: askCommand(entry), dangerouslyDisableSandbox: true });
      const answer = answerOf(r);
      console.log(`[parity] outside the sandbox: the entry stored ${stored}, found by the person's own git ${person}, found by the approved command ${answer === "FOUND"} (${answer})`);
      expect(person).toBe(true);
      expect(answer === "FOUND").toBe(true);
    } finally { removeEntry(entry); }
  }, 120_000);

  test("the outside-the-sandbox card shows the whole command and says it runs as you", async () => {
    const user = temp("l13-card-");
    const ctx = {
      botId: "luna", sessionId: "s1", kind: "bot", computer: "Studio", paths: { scratch: join(user, ".moss", "scratch", "luna") },
      caller: { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" },
    } as unknown as BotSessionContext;
    const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "ask-risky", localComputer: "Studio" });
    const check = botApprovalCheck(broker, { commandsSandboxed: true, readRulesHeld: () => false });
    const command = ["cd C:\\work\\site", "git add -A", "git commit -m 'publish the notes'", "git push origin main"].join("\n");
    const seen: Card[] = [];
    const off = broker.watch((e) => { if (e.type === "requested") seen.push(e.card); });
    const answered = new Promise<void>((resolve) => {
      const stop = broker.watch((e) => {
        if (e.type !== "requested") return;
        stop();
        void broker.answer(e.card.id, { optionId: "deny", hash: e.card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(e.card.id)!, input: "click", at: 1 } }, { role: "app" }).then(() => resolve());
      });
    });
    await check(ctx, () => "user")("Bash", { command, dangerouslyDisableSandbox: true }, { signal: new AbortController().signal, toolUseID: "call_0", requestId: "req_0" } as Parameters<CanUseTool>[2]);
    await answered;
    off();
    expect(seen).toHaveLength(1);
    const card = seen[0]!;
    const shown = card.fields.command;
    const sentence = card.fields.reason;
    console.log(`[parity] outside the sandbox card: the whole command shown ${shown?.type === "code" && shown.code === command}, the sentence "${sentence?.type === "text" ? sentence.text : "?"}"`);
    expect(shown).toEqual({ type: "code", code: command, language: "sh" });
    expect(sentence).toEqual({ type: "text", text: "It runs as you, with the network and everything your account can reach." });
  });
});
