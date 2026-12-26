// A bot's own thread on the real embedded runtime: the model calls MOSS's messaging tools as any other tool, the person reads what was sent, and a message
// that ends the turn ends it without asking the model again.
import { afterAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { catalogPointDecl } from "../../../../plugin-sdk/src/catalogs/index";
import { personMessages } from "../../../src/bots/messages/host";
import { botManifest, pluginFromFolder, tempDir, writePlugin } from "../../../src/bots/tests/fixtures";
import { createBotSide, type BotSide } from "../../../src/bots/wiring";
import { SystemClock } from "../../../src/clock/system-clock";
import { FakePluginRegistry } from "../../../src/contracts/fakes/plugin-registry";
import { botDriverFactory } from "../../../src/runtime-sdk/turn-loop/driver";
import { projectRecords } from "../../../src/sessions/wire";
import { mainSessionIdFor } from "../../../src/sessions/ids";
import { describeWithEmbeddedRuntime } from "../../helpers/embedded-runtime";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

describeWithEmbeddedRuntime("a bot's own thread on the embedded runtime", (spawn) => {
  for (const script of [false, true]) test(`it messages the person, finds an earlier message and ends its turn${script ? ", as a script tool too" : ""}`, async () => {
    const home = tempDir("moss-own-"), root = tempDir("moss-own-plugins-"), id = mainSessionIdFor("luna");
    temps.push(home, root);
    const luna = writePlugin(root, "luna", { "moss.json": botManifest("luna", "Luna", { model: { default: "winter-test/calls" } }), "bot/instructions.md": "You are Luna." });
    let side: BotSide | undefined;
    side = createBotSide({
      home, computer: "Studio", clock: new SystemClock(), defaultModel: () => ({ model: "winter-test/calls" }),
      registry: new FakePluginRegistry({ catalog: catalogPointDecl, plugins: (await pluginFromFolder(luna)).inputs }),
      drivers: botDriverFactory({
        home, spawn, stopGraceMs: 5_000, sandbox: () => ({ enabled: false }), messages: personMessages(() => side!), ...(script ? { execTool: () => true } : {}),
        canUseTool: () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
      }),
    });
    await side.start();
    try {
      const turn = async (n: number, text: string) => {
        await side!.host.sendUser(id, { text, device: "d_1", sentAt: Date.now(), clientMessageId: `m${n}` });
        const until = Date.now() + 30_000;
        while (side!.host.history(id).filter((r) => r.type === "turn_ended").length < n) { if (Date.now() > until) throw new Error("the turn didn't end"); await Bun.sleep(30); }
      };
      // With tools as a script the talking ones stay beside it, under the names of that way.
      const named = (calls: string) => (script ? calls.replaceAll("MessagePerson", "talk__message_person").replaceAll("SearchConversation", "talk__search_conversation") : calls);
      await turn(1, named('CALL MessagePerson {"text":"Peonies it is."}\nCALL SearchConversation {"query":"peonies"}\nCALL MessagePerson {"text":"That is all.","ends_turn":true}\nCALL MessagePerson {"text":"Never written."}'));
      const events = projectRecords(side.host.history(id), { kind: "bot", sealed: true });
      expect(events.filter((e) => e.type === "assistant_message").map((e) => e["text"])).toEqual(["Peonies it is.", "That is all."]);
      expect(events.filter((e) => e.type === "tool_call").map((e) => e["name"])).toEqual(["SearchConversation"]);
      expect(String(events.find((e) => e.type === "tool_result")!["content"] ?? JSON.stringify(events.find((e) => e.type === "tool_result")))).toContain("Peonies it is.");
      expect(events.findLast((e) => e.type === "turn_completed")).toMatchObject({ stopReason: "end_turn" });
      // The person sees nothing of how the turn ended.
      expect(events.slice(events.findIndex((e) => e["text"] === "That is all.")).map((e) => e.type)).toEqual(["assistant_message", "turn_completed"]);
      // The conversation goes on after a turn that ended with its message.
      await turn(2, "and?");
      expect(projectRecords(side.host.history(id), { kind: "bot", sealed: true }).findLast((e) => e.type === "turn_completed")).toMatchObject({ stopReason: "end_turn" });
    } finally { await side.close(); }
  }, 90_000);
});
