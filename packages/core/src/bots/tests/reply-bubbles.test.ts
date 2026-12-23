// A bot's answer, let go bubble by bubble while it is written (reply-bubbles.ts).
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { ReplyBubbles } from "../reply-bubbles";

const { cases } = await Bun.file(join(import.meta.dir, "../../../../../plugins/moss/plugins/conversation/bubble-cases.json")).json() as { cases: { name: string; parts: string[]; first?: string[]; bubbles: string[] }[] };

/** What is let go as the answer comes `size` letters at a time, `ms` apart; the rest comes with the answer itself. */
function come(text: string, size: number, ms = 1) {
  let now = 0;
  const b = new ReplyBubbles({ now: () => now });
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) { now += ms; const r = b.push(text.slice(i, i + size)); if (r !== undefined) out.push(r); }
  const shown = b.shown;
  expect(out.join("")).toBe(shown);
  return { out, shown, logged: b.logged(text) };
}

describe("a bot's answer in its bubbles", () => {
  for (const c of cases) {
    test(c.name, () => {
      const text = c.parts.join("\n\n");
      const alone = c.parts.at(-1)!.startsWith("```");
      for (const size of [1, 2, 3, 5]) {
        const { out, shown, logged } = come(`${text}${alone ? "\n" : ""}`, size);
        // Every bubble before the last is let go on its own; the last one is whole when the answer is (a component and code at their own end).
        expect(out.map((p) => p.trim())).toEqual(alone ? c.parts : [...c.parts.slice(0, -1), ...(c.first ?? [])]);
        expect(logged.startsWith(shown)).toBe(true);
        expect(logged.trim()).toBe(text);
      }
      // In one piece: nothing is let go that isn't whole.
      expect(text.startsWith(come(text, text.length).shown)).toBe(true);
    });
  }

  test("a bubble is let go as soon as the next one's first letters say it is one", () => {
    const b = new ReplyBubbles({ now: () => 0 });
    expect(b.push("Soup it is.\n\n")).toBeUndefined();
    expect(b.push("-")).toBeUndefined();
    expect(b.push(" bread")).toBeUndefined();
    expect(b.push("\n\nB")).toBe("Soup it is.\n\n- bread\n\n");
    expect(b.push("ye")).toBeUndefined();
  });

  const sentence = "The rice wants a hot pan and a little oil before the eggs go back in. ";
  test("a very long paragraph is parted after a whole sentence, and the log reads the same", () => {
    const text = sentence.repeat(25).trim();
    const { out, shown, logged } = come(text, 4);
    expect(out.length).toBeGreaterThan(1);
    for (const p of out) { expect(p.endsWith("in.\n\n")).toBe(true); expect(p.length).toBeLessThan(720); }
    expect(logged.startsWith(shown)).toBe(true);
    expect(logged.replaceAll("\n\n", " ")).toBe(text);
  });
  test("a slow paragraph is parted after eight seconds, at the last whole sentence", () => {
    const { out } = come(sentence.repeat(3).trim(), 2, 100);
    expect(out).toEqual([`${sentence.repeat(2).trim()}\n\n`]);
  });
  test("a price, a sum and a bracket in it don't keep a long paragraph from being parted", () => {
    const text = `It costs $5 a kilo, and 2 * 3 is six; a) comes first. ${sentence.repeat(20)}`.trim();
    expect(come(text, 4).out.length).toBeGreaterThan(1);
  });
  test("a paragraph without an end is read once as it grows", () => {
    const start = performance.now();
    expect(come("and then some more words ".repeat(8_000), 5).out).toEqual([]);
    expect(performance.now() - start).toBeLessThan(2_000);
  });
  test("a long table stays whole, and the words before it don't wait for it", () => {
    const table = `| Place | Why |\n|---|---|\n${`| Casa Azul | ${sentence.trim()} |\n`.repeat(30)}`;
    expect(come(`Here they are:\n\n${table}`, 5).out).toEqual(["Here they are:\n\n"]);
    expect(come(`Here they are:\n${table}`, 5).out).toEqual(["Here they are:\n"]);
    expect(come(`${table}\nThat's all.`, 5).out.map((p) => p.trim())).toEqual([table.trim()]);
  });
  test("long code comes whole and at once: nothing of it before its end, and the words after it don't hold it", () => {
    const code = `\`\`\`ts\n${"const answer = 42; // and more\n\n".repeat(200)}\`\`\``;
    expect(come(`Put this in:\n\n${code}\n\nThen look.`, 7, 40).out.map((p) => p.trim())).toEqual(["Put this in:", code]);
  });
  test("an ordinary paragraph, a long list and long code stay whole", () => {
    expect(come(sentence.repeat(6), 3).out).toEqual([]);
    expect(come(`You need:\n\n${`- ${sentence}\n`.repeat(30)}`, 7).out).toEqual([]);
    expect(come(`\`\`\`\n${`${sentence}\n`.repeat(30)}`, 7).out).toEqual([]);
  });
  test("nothing is parted inside bold words, a link or code", () => {
    const bold = `**${sentence.repeat(14).trim()}**`;
    expect(come(`${bold} Then stop.`, 5).out).toEqual([`${bold}\n\n`]);
  });
  test("an answer the log has in other words stands as the log has it; the next answer begins anew", () => {
    const b = new ReplyBubbles({ now: () => 0 });
    expect(b.push("One.\n\nTwo")).toBe("One.\n\n");
    expect(b.logged("Something else.")).toBe("Something else.");
    expect(b.shown).toBe("");
    expect(b.push("Three.\n\nFour")).toBe("Three.\n\n");
  });
});
