// Cards in the engine's own words (`Card.say`), and a card of things this app has never heard of: drawn whole on the app's own page.
// The cards are the engine's (packages/core/test/approvals/engine-cards.json).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sealedEscape, type CardSay } from "@waifucave/moss-protocol";
import { alwaysSentence, summarize } from "../src/main/card-summary";
import { ownCardPage, summaryFieldPage } from "../src/main/sealed-pages";
import type { SealedCard } from "../src/main/sealed";

type Entry = { site: string; card: SealedCard & { say?: CardSay }; drawn: { name: string; label: string; value: { type: string; text?: string; code?: string; items?: string[]; rows?: { label: string; value: string }[] } }[] };
const FILE = JSON.parse(readFileSync(join(import.meta.dir, "../../../packages/core/test/approvals/engine-cards.json"), "utf8")) as { engine: Entry[]; invented: Entry[] };
const esc = (s: string) => sealedEscape(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const pageOf = (c: Entry["card"]): string => ownCardPage({
  cardId: c.id, token: "t", origin: c.origin, issuedAt: c.issuedAt, expiresAt: c.expiresAt, fields: c.fields, options: c.options, computer: c.computer,
  ...(c.children ? { children: c.children } : {}), ...(c.say ? { say: c.say } : {}),
  ...(() => { const s = summarize(c, "Cook", undefined), a = alwaysSentence(c, "Cook", undefined); return { ...(s ? { summary: s } : {}), ...(a ? { always: a } : {}) }; })(),
});
const words = (html: string): string => html.replace(/<(style|script)[\s\S]*?<\/\1>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const start = FILE.engine.find((e) => e.card.say?.ask === "Cook wants to start OpenCode on Beta")!.card;

describe("starting a coding agent", () => {
  test("its line, what it is asked to do as text, and one line for Always; no table and no machine words", () => {
    const s = summarize(start, "Cook", undefined)!;
    expect(s.ask).toBe("Cook wants to start OpenCode on Beta");
    expect(s.preview).toEqual({ kind: "lines", mono: false, hidden: 0, lines: [expect.stringContaining("Write a short, fun file called hello_kitchen.md")] });
    expect(s.preview).toEqual({ kind: "lines", mono: false, hidden: 0, lines: [expect.stringContaining("which model you are.")] });
    expect(s.shortened).toBe(false);
    expect(alwaysSentence(start, "Cook")).toBe("Always: Cook may start OpenCode on Beta");
    const first = words(pageOf(start).replace(/<details[\s\S]*?<\/details>/, ""));
    expect(first).toContain("Allow Cook to start OpenCode on Beta?");
    expect(first).toContain("Always: Cook may start OpenCode on Beta");
    expect(first).not.toMatch(/opencode|whatever it touches|kind|target/);
    expect(words(summaryFieldPage({ cardId: "c", token: "t", field: "summary", summary: s }))).toContain("Allow Cook to start OpenCode on Beta?");
  });
});

describe("every card, on the app's own page", () => {
  test("each value of every card the engine raises, and of the invented ones, is on it", () => {
    for (const { card, drawn } of [...FILE.engine, ...FILE.invented]) {
      const html = pageOf(card);
      for (const f of drawn) {
        if (f.name in card.fields === false) continue; // a part of the card itself: the phones draw it; the desktop reads its own engine's cards
        // The four words of a device's add card have a drawing of their own.
        if (html.includes("pair-word")) continue;
        const v = f.value;
        if (v.type === "picture") { expect(html).toContain("data:image/png;base64,"); continue; }
        const raw = card.fields[f.name] as { type?: string; code?: string; language?: string };
        const said = raw?.type === "code" && raw.language === "json" ? [raw.code!] : v.type === "text" ? [v.text!] : v.type === "code" ? [v.code!] : v.type === "list" ? v.items! : v.rows!.flatMap((r) => [r.label, r.value]);
        for (const t of said) expect(html).toContain(esc(t));
      }
      for (const o of card.options) expect(html).toContain(`data-option="${o.id}"`);
    }
  });
});

describe("whose asking it is", () => {
  const foot = (html: string) => words(html.slice(html.indexOf('<div class="own-foot"')));
  const cards = FILE.engine.map((e) => e.card).filter((c) => c.pluginId !== undefined && (c.fields.source as { type?: string } | undefined)?.type === "text");

  test("under the answers of a card nothing stands: a plugin's id its words say already isn't said again, one they don't say is in its details", () => {
    expect(cards.length).toBeGreaterThan(1);
    for (const card of cards) for (const [id, said] of [[card.pluginId!, true], ["acme.other-name", false]] as const) {
      const html = ownCardPage({ cardId: card.id, token: "t", origin: card.origin, issuedAt: card.issuedAt, expiresAt: card.expiresAt, fields: card.fields, options: card.options, computer: card.computer, who: { pluginId: id }, ...(card.say ? { say: card.say } : {}) });
      const details = html.match(/<details class="all"[\s\S]*?<\/details>/)?.[0] ?? "";
      expect([id, foot(html).includes(id), details.includes('data-name="who"'), words(details).includes(id) || said]).toEqual([id, false, !said, true]);
      expect(words(html.replace(details, "")).includes("acme.other-name")).toBe(false);
    }
  });
});
