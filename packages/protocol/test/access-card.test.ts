// The drawing every surface shares for a card that asks whether an app may be used (access-card.ts), and the icons an app holds for it.
import { describe, expect, test } from "bun:test";
import { ACCESS_MARKS, AccessIcons, accessBehindHtml, accessCardHtml, accessCardOf, sealedEscape, shortAccessCardOf, splitOptions } from "../src";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const esc = (t: string): string => t.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const card = (over: Record<string, unknown> = {}, fields: Record<string, unknown> = {}) => ({ access: "app", accessRow: "opensky:com.apple.TextEdit", computer: "Studio", fields: { title: { type: "text", text: "Allow Alpha to use TextEdit?" }, ...fields }, ...over });
const html = (c: ReturnType<typeof card>, icon?: string) => accessCardHtml(accessCardOf(c)!, { escape: sealedEscape, esc, ...(icon === undefined ? {} : { icon }) });

describe("the access card's drawing", () => {
  test("only an access card with a question has one", () => {
    expect(accessCardOf(card({ access: undefined }))).toBeUndefined();
    expect(accessCardOf({ access: "app", fields: {} })).toBeUndefined();
    expect(accessCardOf(card())).toEqual({ kind: "app", title: "Allow Alpha to use TextEdit?", mark: "app", letter: "T" });
    expect(accessCardOf(card({}, { reason: { type: "text", text: "This app can run commands." } }))!.note).toBe("This app can run commands.");
    expect(accessCardOf(card({ say: { ask: "Allow Alpha to use TextEdit?", labels: {}, always: "Always allow counts for all bots and agents.", said: [] } }))!.reach).toBe("Always allow counts for all bots and agents.");
  });

  test("the app's icon where there is one, else its first letter; the mouse and keyboard and the person's own browser have their marks", () => {
    expect(html(card(), PNG)).toContain(`src="data:image/png;base64,${PNG}"`);
    expect(html(card())).toContain('aria-hidden="true">T</span>');
    expect(html(card(), 'x" onerror="1')).toContain('aria-hidden="true">T</span>');
    expect(accessCardOf(card({ access: "foreground", accessRow: "opensky:foreground" }))!.mark).toBe("pointer");
    expect(accessCardOf(card({ accessRow: "opensky:browser-extension" }))!.mark).toBe("browser");
    // A question that asks something else about the browser has no letter of an app: the tile has the browser's mark.
    const other = accessCardOf(card({ fields: { title: { type: "text", text: "Use MOSS's browser instead?" } } }))!;
    expect(other).toMatchObject({ mark: "app", letter: "" });
    expect(accessCardHtml(other, { escape: (t) => t, esc: (t) => t })).toContain(ACCESS_MARKS.browser);
    expect(accessCardOf(card({}, { title: { type: "text", text: "Allow Bot to use 写真?" } }))!.letter).toBe("写");
    expect(["Connect Linear?", "Set up Google?"].map((text) => accessCardOf(card({}, { title: { type: "text", text } }))!.letter)).toEqual(["L", "G"]);
  });

  test("the marks are the ones of MOSS's icon set", async () => {
    const { paths } = await Bun.file(`${import.meta.dir}/../../plugin-sdk/src/ui/icons/icons.json`).json() as { paths: Record<string, string> };
    expect(ACCESS_MARKS).toEqual({ pointer: paths.pointer!, browser: paths.window!, lock: paths.lock! });
  });

  test("the note comes before the line on how far Always allow reaches, each a line of its own", () => {
    const both = html(card({ say: { ask: "", labels: {}, always: "Counts for <all>.", said: [] } }, { reason: { type: "text", text: "This app can run commands." } }));
    expect(both).toContain('<p class="access-note">This app can run commands.</p><p class="access-note">Counts for &lt;all>.</p>');
    expect(html(card())).not.toContain("access-note");
  });

  test("in the engine's two short lines: what it wants read stays in view, all else stands behind the control", () => {
    const text = (t: string) => ({ type: "text", text: t });
    const say = { ask: "Connect Apple Calendar for Juniper?", labels: { reads: "Reads" }, always: "Always: for all bots.", said: ["title", "computer"], title: "Connect Apple Calendar?", line: "Juniper wants to find a free evening." };
    const fields = { reason: text("macOS asks next."), reads: text("Your events"), computer: text("Studio") };
    const open = shortAccessCardOf(card({ say: { ...say, acts: ["reason"] } }, fields))!;
    expect(open).toMatchObject({ title: say.title, short: { line: say.line, open: ["macOS asks next."], behind: ["Reads: Your events", "Always: for all bots."] } });
    expect(accessCardHtml(open, { escape: sealedEscape, esc })).toContain('<p class="access-line">Juniper wants to find a free evening.</p><p class="access-note">macOS asks next.</p></div>');
    expect(accessBehindHtml(open, { escape: sealedEscape, esc })).toBe('<p class="access-note">Reads: Your events</p><p class="access-note">Always: for all bots.</p>');
    expect(shortAccessCardOf(card({ say }, fields))!.short).toEqual({ line: say.line, open: [], behind: ["macOS asks next.", "Reads: Your events", "Always: for all bots."] });
    // An older engine sends neither line: the card is as it was, with nothing behind.
    expect(shortAccessCardOf(card({}, fields))).toEqual(accessCardOf(card({}, fields))!);
    expect(accessBehindHtml(accessCardOf(card({}, fields))!, { escape: sealedEscape, esc })).toBe("");
  });

  test("a name in the question stays text", () => {
    expect(html(card({}, { title: { type: "text", text: "Allow A to use <img src=x>?" } }))).toContain("&lt;img src=x>");
  });

  test("the answers in view and the others keep the engine's order", () => {
    const options = [{ id: "always" }, { id: "session", more: true }, { id: "once", more: true }, { id: "refuse", more: true }];
    expect(splitOptions(options)).toEqual({ shown: [options[0]!], more: options.slice(1) });
  });
});

describe("the icons an app holds", () => {
  test("one question for a card's icon, held for the next card about the same app; a card without a row asks nothing", async () => {
    const asked: string[] = [];
    const icons = new AccessIcons(async (computer, id) => { asked.push(`${computer} ${id}`); return PNG; });
    icons.want(card());
    icons.want(card());
    icons.want({ computer: "Studio" });
    await icons.ready(card());
    expect(icons.of(card())).toBe(PNG);
    icons.want(card());
    expect(asked).toEqual(["Studio opensky:com.apple.TextEdit"]);
    expect(icons.of(card({ computer: "Beta" }))).toBeUndefined();
  });

  test("one that isn't a small PNG, a failed question or a slow one leaves the tile, and the card isn't held up", async () => {
    let n = 0;
    const icons = new AccessIcons(async () => { n++; if (n === 1) throw new Error("off"); return "not a picture"; });
    for (let i = 0; i < 2; i++) { icons.want(card()); await icons.ready(card()); expect(icons.of(card())).toBeUndefined(); }
    const slow = new AccessIcons(() => new Promise(() => {}));
    slow.want(card());
    const t = performance.now();
    await slow.ready(card(), 30);
    expect(performance.now() - t).toBeLessThan(1_000);
  });
});
