// The one line a bot's turn leaves in the engine's log: when its answer went out, in numbers, and none of its words.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { DurableSessionHost } from "../../sessions/durable-host";

/** Seven paragraphs, a table and a list, after a search: the shape and the pace of an answer of 2,900 letters. */
const PARTS = [
  "I found three that fit, all with a direct train and a kitchen you can really cook in, and I left out everything that is fully booked in the week you named or that asks for the whole amount in advance.",
  "The first one is the quietest. It has its own garden, and the beach is four minutes away on foot.",
  "Here is how they compare:",
  "| Place | Price | Beach |\n|---|---|---|\n| Casa Azul | 90 | 4 min |\n| The Mill | 75 | 12 min |\n| Pine House | 110 | 2 min |",
  "What speaks for each of them:\n\n- **Casa Azul**: quiet, with a garden\n- **The Mill**: the cheapest\n- **Pine House**: closest to the water",
  "The Mill is the one to drop first. Twelve minutes is a long way with a cool box.",
  "Pine House costs the most, and you would mostly pay for the view.",
  "I would take Casa Azul.",
];

describe("when a bot's answer goes out", () => {
  test("each bubble goes out while the rest is still being written, a table and a list too, and the log says when", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-times-")), clock = new FakeClock(), lines: string[] = [];
    try {
      const host = new DurableSessionHost({ home, clock, computer: "Laptop", runsHere: () => true, mayStart: () => true, log: (l) => lines.push(l) });
      const driver = new FakeSessionDriver({ canFold: true });
      host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Laptop" }, driver);
      const off = host.follows("b_alpha");
      host.follows("b_alpha")();
      const began = clock.now(), out: { at: number; says: string }[] = [];
      host.onTransient("b_alpha", (e) => { if (e.type === "reply_bubble") out.push({ at: clock.now() - began, says: String(e["text"]).trim() }); });
      await host.sendUser("b_alpha", { text: "a house by the sea?", device: "laptop", sentAt: clock.now(), clientMessageId: "m1" });
      await flush();
      clock.advance(3_000);
      driver.emit({ type: "tool_call", threadId: "main", callId: "1", name: "WebSearch", argsJson: "{}" });
      clock.advance(4_000);
      driver.emit({ type: "tool_result", threadId: "main", callId: "1", output: "", isError: false });
      clock.advance(1_000);
      const text = PARTS.join("\n\n");
      for (let at = 0; at < text.length; at += 20) { driver.emit({ type: "assistant_delta", threadId: "main", delta: text.slice(at, at + 20) }); clock.advance(100); }
      driver.emit({ type: "assistant_message", threadId: "main", text });
      driver.end({ text });
      await flush();
      off();
      expect(out.map((o) => o.says)).toEqual(PARTS.slice(0, -1));
      // The first is there within what it takes to write it, seconds before the last.
      expect(out[0]!.at).toBeLessThan(8_000 + (PARTS[0]!.length / 20 + 2) * 100);
      expect(out.at(-1)!.at - out[0]!.at).toBeGreaterThan(2_000);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^session b_alpha: turn over after [\d.]+ s: last tool done 7\.0, first letters 8\.0 \(\d+ in \d+ pieces\), bubbles (?:[\d.]+>1 ){6}[\d.]+>1, answer whole [\d.]+, followers 1$/);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});
