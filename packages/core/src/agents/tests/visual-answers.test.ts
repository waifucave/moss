// The visual answers section in a coding agent's instructions: a session the person opens from MOSS's own window carries it
// (the window draws OpenUI Lang blocks); one opened from a phone or the terminal, and a bot's agent, do not. The
// scripted agent has no system-prompt channel, so the instructions reach it as its first prompt's preamble, as they do
// for every ACP agent whose row names none.
import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import type { Caller } from "@waifucave/moss-protocol";
import { WELL_BEHAVED_QUIRKS } from "../../contracts/fakes/agent-backend";
import { VISUAL_ANSWERS_TEXT } from "../../bots/visual-answers";
import { readAgentRecord } from "../records";
import { agentMethods } from "../rpc";
import { waitFor, World, type WorldOptions } from "./world";

setDefaultTimeout(60_000);

let world: World | undefined;
afterEach(async () => {
  await world?.close();
  world = undefined;
});
const make = (o: WorldOptions = {}) => (world = new World(o));
const DEVICE = "d".repeat(16);

/** Starts a session through the `agent.start` door as `caller`, and answers the text of the scripted agent's first prompt. */
async function firstPromptOf(w: World, caller: Caller, mayStart = false): Promise<{ session: string; text: string }> {
  const methods = agentMethods({ manager: w.manager, backends: () => [w.backend], computer: "Studio", localDevice: () => DEVICE, ...(mayStart ? { phoneMayStart: () => true } : {}) });
  const { session } = (await methods["agent.start"]!({ backend: "fake", computer: "Studio", root: "home/Studio/project1", prompt: "Fix it." }, { caller })) as { session: string };
  await waitFor(() => w.report("prompt").length >= 1, "the agent's first prompt");
  return { session, text: String(w.report("prompt")[0]!["text"]) };
}

describe("a coding agent's visual answers", () => {
  test("a session the person opens from MOSS's window carries the section after the essentials, before their words; its record keeps it", async () => {
    const w = make({ script: [[{ say: "Done." }]] });
    const { session, text } = await firstPromptOf(w, { kind: "user", client: "app" });
    expect(text).toContain("You are working with the user in MOSS");
    expect(text).toContain(VISUAL_ANSWERS_TEXT);
    expect(text.indexOf(VISUAL_ANSWERS_TEXT)).toBeGreaterThan(text.indexOf("You are working with the user in MOSS"));
    expect(text).toEndWith("Fix it.");
    expect(readAgentRecord(w.mossHome, session)?.visual).toBe(true);
  });

  test("a session from a phone or the terminal does not: neither draws it", async () => {
    for (const client of ["ios", "android", "cli"] as const) {
      const w = make({ script: [[{ say: "Done." }]] });
      const { session, text } = await firstPromptOf(w, { kind: "user", client, device: DEVICE }, client !== "cli");
      expect(text).toContain("You are working with the user in MOSS");
      expect(text).not.toContain(VISUAL_ANSWERS_TEXT);
      expect(readAgentRecord(w.mossHome, session)?.visual).toBeUndefined();
      await w.close();
      world = undefined;
    }
  });

  test("a bot's background agent does not: its reply goes to the bot, not to a window", async () => {
    const w = make({ script: [[{ say: "Done." }]] });
    const r = await w.delegate();
    await waitFor(() => w.report("prompt").length >= 1, "the agent's first prompt");
    expect(String(w.report("prompt")[0]!["text"])).not.toContain(VISUAL_ANSWERS_TEXT);
    expect(readAgentRecord(w.mossHome, r.sessionId)?.visual).toBeUndefined();
  });

  test("an agent with a system-prompt channel (MOSS's own coding agent, Claude Code) gets it appended to its system prompt, not in the first message", async () => {
    const quirks = { ...WELL_BEHAVED_QUIRKS, mcp: { ...WELL_BEHAVED_QUIRKS.mcp, systemPromptChannel: "_meta.systemPrompt" as const } };
    const w = make({ quirks, script: [[{ say: "Done." }]] });
    const { text } = await firstPromptOf(w, { kind: "user", client: "app" });
    const meta = w.report("session")[0]!["meta"] as { systemPrompt?: { append?: string } } | null;
    expect(meta?.systemPrompt?.append).toContain(VISUAL_ANSWERS_TEXT);
    expect(text).toBe("Fix it.");
  });
});
