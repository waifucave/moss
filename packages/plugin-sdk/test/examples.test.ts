// The example plugins, used as a person would: text with an emoji at a limit stays whole.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { cleanNote, NOTE_TEXT_MAX } from "../examples/example-notes/server/notes";
import { rainAlert, start, stop } from "../examples/example-weather/server/index";

const EMOJI = "😀"; // one character, two UTF-16 units

describe("the examples cut a person's words between characters", () => {
  test("Notes: a note with an emoji at the 200th unit", () => {
    const note = cleanNote(`${"n".repeat(NOTE_TEXT_MAX - 1)}${EMOJI} and more`);
    expect(note.isWellFormed()).toBe(true);
    expect(note).toBe(`${"n".repeat(NOTE_TEXT_MAX - 1)}${EMOJI}`);
  });

  test("Weather: /rain-alert for a place with an emoji at the 60th unit", async () => {
    const sent: { title: string }[] = [];
    start({ notify: { send: async (n: { title: string }) => { sent.push(n); } } } as never);
    try {
      const said = await rainAlert({ place: `${"p".repeat(59)}${EMOJI}` });
      expect(sent[0]!.title).toBe(`Rain in ${"p".repeat(59)}${EMOJI}`);
      expect(said.text.isWellFormed()).toBe(true);
    } finally { stop(); }
  });

  test("Weather: the forecast server keeps a place with an emoji at the 60th unit", async () => {
    const data = mkdtempSync(join(tmpdir(), "moss-example-weather-"));
    try {
      const place = `${"p".repeat(59)}${EMOJI}`;
      const server = Bun.spawn([process.execPath, join(import.meta.dir, "../examples/example-weather/stdio/forecast.mjs"), data], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
      server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "save_place", arguments: { place } } })}\n`);
      server.stdin.end();
      const answer = JSON.parse((await new Response(server.stdout).text()).trim()) as { result: { content: { text: string }[] } };
      expect(answer.result.content[0]!.text).toBe(`Saved your place: ${place}.`);
      expect(readFileSync(join(data, "place.txt"), "utf8")).toBe(`${place}\n`);
    } finally { rmSync(data, { recursive: true, force: true }); }
  });
});
