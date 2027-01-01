// A permission card in the message box and behind the bell (the design of 2026-12-24): a short question, one sentence, what it is done to, "Details" for the
// rest, and every answer that says yes filled in the bot's own colour.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { answerColours, ANSWER_FILLS } from "../src/main/card-colours";
import { CardFrameHeights } from "../src/main/press";
import { cardQuestion, ownCardPage } from "../src/main/sealed-pages";
import { roomForCard } from "../src/window/cards/CardFrame";

const text = (t: string) => ({ type: "text" as const, text: t });
const options = [{ id: "deny", kind: "deny" as const, label: "Deny" }, { id: "allow", kind: "approve" as const, label: "Allow" }, { id: "always", kind: "approve" as const, label: "Always allow", remember: "always" as const }];
const fields = { title: text("Run a command"), what: text("Bash"), command: { type: "code" as const, code: "git push" }, computer: text("Studio"), reason: text("The branch is ready.") };
const say = { ask: "Luna wants to run a command on Studio", labels: { reason: "Good to know" }, said: ["computer", "title", "what"], title: "Run a command?", line: "Luna wants to run this command on Studio.", acts: ["command"], words: "The sentence is Luna's own description." };
const base = { cardId: "card_x", token: "se_1", origin: "bot" as const, issuedAt: 0, expiresAt: null, options, fields };
const page = (over: object) => ownCardPage({ ...base, ...over } as never);
const main = (html: string) => html.slice(html.indexOf("<main"));

describe("the card's page in the message box", () => {
  test("the question, the sentence and the command stand on it; everything else is behind Details", () => {
    const html = main(page({ stands: "box", say })), open = html.indexOf("<details"), first = html.slice(0, open), behind = html.slice(open, html.indexOf("</details>"));
    expect(first).toContain('<h1 class="ask">Run a command?</h1>');
    expect(first).toContain('<p class="line-said">Luna wants to run this command on Studio.</p>');
    expect(first).toContain("git push");
    expect(html).not.toContain("<details class=\"all\" open");
    expect(behind).toContain("<summary>Details</summary>");
    for (const word of ["The branch is ready.", "Good to know", "Bash", "Studio", "The sentence is Luna"]) { expect(behind).toContain(word); if (word !== "Studio") expect(first).not.toContain(word); }
  });
  test("a question of macOS: its words scroll too, and every answer stands outside them, none drawn as the one to press; in a low window the card takes what is left", () => {
    const asks = { ...base, fields: { title: text("Answer macOS on Studio?"), detail: text("macOS: Open it?") }, options: [{ id: "b0", kind: "approve", label: "Cancel" }, { id: "b1", kind: "approve", label: "Open" }, { id: "always", kind: "approve", label: "Always allow" }, { id: "no", kind: "deny", label: "Not now" }],
      access: { mark: "question", letter: "", title: "Answer macOS on Studio?", short: { line: "Luna wants the answer “Open”.", open: [], asks: "Open it?", behind: [] } } };
    const html = main(ownCardPage({ ...asks, stands: "box" } as never)), foot = html.indexOf('<div class="own-foot"');
    expect(html.indexOf('<div class="own-read">')).toBeGreaterThan(-1);
    expect(html.indexOf("Open it?")).toBeLessThan(foot);
    for (const option of ["b0", "b1", "always", "no"]) expect(html.indexOf(`data-option="${option}"`)).toBeGreaterThan(foot);
    expect([...html.matchAll(/data-secondary="yes" data-option="(\w+)"/g)].map((m) => m[1])).toEqual(["b0", "b1"]);
    expect([...html.matchAll(/data-own="yes" data-option="(\w+)"/g)].map((m) => m[1])).toEqual(["always", "no"]);
    expect([900, 468].map(roomForCard)).toEqual([558, 254]);
  });
  test("its words stand in a part that scrolls and its answers outside it, with what it costs beside them; the card in a window of its own keeps its one page", () => {
    const costs = { ...fields, source: { type: "rows" as const, rows: [{ label: "Price", value: "About $0.134" }, { label: "MOSS Pictures says", value: "Lite" }] } };
    for (const stands of ["box", "bell"]) {
      const html = main(page({ stands, say: { ...say, acts: ["command", "source"] }, fields: costs })), foot = html.indexOf('<div class="own-foot">');
      const words = html.slice(html.indexOf('<div class="own-read">'), foot), answers = html.slice(foot);
      expect(words).toContain("git push");
      expect(words).not.toContain("<button type=\"button\" class=\"seal-button");
      expect(words.split("<div").length).toBe(words.split("</div>").length);
      for (const label of ["Allow", "Always allow", "Deny"]) expect(answers).toContain(`>${label}<`);
      expect(answers).toContain('<p class="foot-price"><span>Price</span> About $0.134</p>');
    }
    expect(main(page({ stands: "box", say }))).not.toContain("foot-price");
    expect(main(page({ say, fields: costs }))).not.toContain("own-read");
  });
  test("its height is its words' and its answers', whatever the frame has; a small card about an app has no part that scrolls, and is as high as it is", () => {
    const html = page({ stands: "box", say }), code = html.slice(html.indexOf("const whole = () =>"), html.indexOf('addEventListener("resize", () => size())'));
    const height = (parts: Record<string, number>, room: number) => {
      const own = { dataset: {} as Record<string, string>, getBoundingClientRect: () => ({ height: parts[".own"] ?? 0 }) };
      const at = (name: string) => name === ".own" ? own : parts[name] === undefined ? null : { getBoundingClientRect: () => ({ height: parts[name]! }), scrollTop: 0, clientHeight: 100, scrollHeight: parts[name] };
      return [new Function("document", "innerHeight", `${code}; return whole();`)({ querySelector: at }, room), own.dataset];
    };
    const parts = { ".own": 300, ".own-read": 300, ".own-all": 350, ".own-foot": 140 };
    expect(height(parts, 900)).toEqual([503, { low: "no", long: "no", more: "no" }]);
    expect(height({ ...parts, ".foot-price": 20, ".own-foot": 160 }, 400)).toEqual([503, { low: "no", long: "yes", more: "yes" }]);
    expect(height(parts, 200)[1]).toMatchObject({ low: "yes" });
    expect(height({ ".own": 96, ".own-foot": 40 }, 400)).toEqual([96, {}]);
  });
  test("behind the bell the line over it has the question, so the page has the sentence alone", () => {
    const html = main(page({ stands: "bell", say }));
    expect(html).not.toContain("<h1");
    expect(html).toContain("Luna wants to run this command on Studio.");
    expect(cardQuestion({ say, fields })).toBe("Run a command?");
    expect(cardQuestion({ fields })).toBe("Run a command");
  });
  test("a card without the engine's two lines keeps its title over its sentence", () => {
    const html = main(page({ stands: "box", say: { ask: say.ask, labels: {}, said: say.said } }));
    expect(html).toContain('<h1 class="ask">Run a command</h1>');
    expect(html).toContain('<p class="line-said">Luna wants to run a command on Studio</p>');
    expect(html).toContain("git push");
  });
  test("a command says what it is; any other field that stands open keeps its heading", () => {
    const bare = (html: string) => /class="field main( bare)?" data-name="command"/.exec(html)?.[1];
    expect(bare(page({ stands: "box", say }))).toBe(" bare");
    const model = page({ stands: "box", say: { ...say, labels: { command: "Which model" } } });
    expect(bare(model)).toBeUndefined();
    expect(model).toContain("Which model");
  });
  test("the answers: yes first, Deny last", () => {
    const html = page({ stands: "box", say });
    expect([...html.matchAll(/data-option="([a-z]+)"/g)].map((m) => m[1])).toEqual(["allow", "always", "deny"]);
  });
  test("something cut short stands open from the start, whole", () => {
    const long = `printf '${"word ".repeat(400)}end'`;
    const html = main(page({ stands: "box", say, fields: { ...fields, command: { type: "code", code: long } } }));
    expect(html).toContain('<details class="all" open');
    expect(html).toContain("word end");
  });
});

describe("the answers' colours", () => {
  test("they are the reply cards' own, value for value", () => {
    const css = readFileSync(join(import.meta.dir, "../../../plugins/moss/plugins/conversation/client/styles.css"), "utf8");
    const palette = [...css.matchAll(/\.cl-conv-ui\[data-accent="([a-z]+)"\],\n[^{]+\{\n\s*--cl-conv-ui-accent: light-dark\((#[0-9A-F]+), (#[0-9A-F]+)\);/g)].map((m) => [m[1]!, [m[2]!, m[3]!]] as const);
    expect(palette).toHaveLength(11);
    expect(Object.fromEntries(palette) as object).toEqual(ANSWER_FILLS as object);
  });
  test("a bot's yes wears its bright colour in both looks, with letters that read on it; a black bot is white in dark", () => {
    const ember = answerColours({ name: "Luna", face: { color: "ember" } });
    expect(ember).toEqual({ light: { fill: "#F4893A", ink: "#000000" }, dark: { fill: "#F4893A", ink: "#000000" } });
    expect(answerColours({ name: "Luna", face: { color: "ink" } })).toEqual({ light: { fill: "#141414", ink: "#FFFFFF" }, dark: { fill: "#FAFAFA", ink: "#000000" } });
    const html = page({ stands: "box", say, answers: ember });
    expect(html).toContain("#F4893A");
  });
});

test("a card's frame that measures itself grows with its details and goes back with them; any other only grows", () => {
  const heights = new CardFrameHeights();
  expect([heights.report("a", 120, true), heights.report("a", 260, true), heights.report("a", 260.4, true), heights.report("a", 120, true)]).toEqual([120, 260, undefined, 120]);
  expect(heights.report("b", 260)).toBe(260);
  expect(heights.report("b", 120)).toBeUndefined();
});
