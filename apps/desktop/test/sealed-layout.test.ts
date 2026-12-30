// A sealed page never overflows its frame and never shows a scroll bar (lane RT, the CI lane's finding): with classic scroll
// bars (macOS "Show scroll bars: Always", or by default with a mouse that has no scroll surface; GitHub's macOS runner) a button
// page that overflowed its frame by its status line got space-taking bars, the button showed 47.5% of itself, and every
// press was refused `not-visible`: Approve did nothing, anywhere. This lays the pages out in a real Electron (offscreen, never
// shown; test/sealed-layout/main.mjs) at every label length, language, look and font size the cards use, in a frame sized as a
// part sizes it (the page's own report) and an own card window sized as the app sizes it, and measures inside each page, as
// laid out and with classic bars forced on that one document (never a system setting).
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as codePages from "../src/main/sealed-pages";
import { redrawRun } from "./sealed-redraw";
import { settlingRun } from "./card-settling";
import { CASES, SIZES, sightRun } from "./card-in-sight";
import { closingRun } from "./card-closing";
import * as mossPages from "../../moss/src/main/sealed-pages";

const root = join(import.meta.dir, "..");
const ci = process.env.CI === "true" && process.env.MOSS_UI_TESTS === "1";
const localElectron = process.env.MOSS_UI_LOCAL_ELECTRON;
const enabled = ci || (localElectron !== undefined && localElectron !== "");

function electron(): string {
  if (localElectron !== undefined && localElectron !== "") {
    // A local run's Electron never comes to the front: the background-only copy (scripts/background-electron.ts).
    if (process.platform === "darwin") {
      const v = spawnSync("plutil", ["-extract", "LSBackgroundOnly", "raw", join(dirname(dirname(localElectron)), "Info.plist")], { encoding: "utf8" });
      if (v.status !== 0 || v.stdout.trim() !== "true") throw new Error("MOSS_UI_LOCAL_ELECTRON is not a background-only Electron");
    }
    return localElectron;
  }
  return createRequire(join(root, "package.json"))("electron") as string;
}

/** How many runs of the real Electron the cases are shared among (see the test). */
const SHARDS = 4;
const TOKEN = "t".repeat(43);
const LABELS: Record<string, string> = {
  allow: "Allow", deny: "Deny", once: "Allow once", session: "Allow for this session", always: "Always allow", approve: "Approve",
  open: "Open MOSS Code", german: "Für diese Sitzung immer erlauben", japanese: "このセッションでは常に許可する", arabic: "السماح دائمًا لهذه الجلسة",
  emoji: "✅ Allow 🚀", long: "Allow this plugin to read every file in the project folder and the shared notes, for this session only",
  longest: "Allow ".repeat(60).trim(),
};
const FONTS: Record<string, string | undefined> = { default: undefined, small: "11px", large: "40px" };

interface Case { name: string; kind: "button" | "own" | "field"; html: string }
function cases(app: "MOSS Code" | "MOSS", { buttonPage, ownCardPage, summaryFieldPage }: typeof codePages): Case[] {
  const out: Case[] = [];
  for (const [ln, label] of Object.entries(LABELS)) {
    for (const [fn, size] of Object.entries(FONTS)) {
      const tokens = size === undefined ? undefined : ({ "card.font.size": size } as Record<string, string>);
      for (const [kind, remember] of [["approve", undefined], ["deny", undefined], ["approve", "always"]] as const) {
        out.push({ name: `button ${kind}${remember ? " always" : ""} "${ln}" font ${fn}`, kind: "button", html: buttonPage({ cardId: "card_x", token: TOKEN, option: "o", label, kind, ...(remember ? { remember } : {}), ...(tokens ? { tokens } : {}) }) });
      }
    }
  }
  for (const look of ["check", "cross", "open"] as const) out.push({ name: `glyph ${look}`, kind: "button", html: buttonPage({ cardId: "card_x", token: TOKEN, option: "o", label: "Allow", kind: look === "cross" ? "deny" : "approve", look }) });
  const options = [{ id: "allow_once", kind: "approve" as const, label: "Allow once" }, { id: "always", kind: "approve" as const, label: "Always allow", remember: "always" as const }, { id: "deny", kind: "deny" as const, label: "Deny" }];
  out.push({ name: "own card, short", kind: "own", html: ownCardPage({ cardId: "card_x", token: TOKEN, origin: "user", issuedAt: 0, expiresAt: null, fields: { title: { type: "text", text: "Run a command?" } }, options }) });
  out.push({ name: "own card, long labels", kind: "own", html: ownCardPage({ cardId: "card_x", token: TOKEN, origin: "user", issuedAt: 0, expiresAt: null, fields: { title: { type: "text", text: "Run a command?" } }, options: options.map((o) => ({ ...o, label: LABELS.long! })) }) });
  out.push({ name: "own card, a plugin's", kind: "own", html: ownCardPage({ cardId: "card_x", token: TOKEN, origin: "user", issuedAt: 0, expiresAt: null, who: { pluginId: "deck" }, fields: { title: { type: "text", text: "Add this plugin?" }, what: { type: "list", items: ["Its name: Deck", "It runs no code."] }, source: { type: "text", text: "It was found on disk." } }, options: [{ id: "approve", kind: "approve", label: "Turn on" }, { id: "deny", kind: "deny", label: "Don't" }] }) });
  // A very long unbroken word (a path, a hash, a URL with no break) in the title, a field and a label: it wraps, never widens the card.
  const word = "x".repeat(600);
  out.push({ name: "own card, a very long unbroken word", kind: "own", html: ownCardPage({ cardId: "card_x", token: TOKEN, origin: "user", issuedAt: 0, expiresAt: null, fields: { title: { type: "text", text: `Open ${word}?` }, command: { type: "code", code: `cat /${word}/${word}`, language: "sh" }, detail: { type: "text", text: `https://example.com/${word}` } }, options: options.map((o, i) => (i === 0 ? { ...o, label: word.slice(0, 200) } : o)) }) });
  out.push({ name: "own card, taller than its window", kind: "own", html: ownCardPage({ cardId: "card_x", token: TOKEN, origin: "user", issuedAt: 0, expiresAt: null, fields: { title: { type: "text", text: "Run a command?" }, command: { type: "code", code: Array.from({ length: 120 }, (_, i) => `echo line ${i}`).join("\n"), language: "sh" }, detail: { type: "text", text: "word ".repeat(600) } }, options }) });
  // A tool card's fields with a command that holds a path: at some length its last word just fits, and a bar that takes width wraps it.
  for (let n = 0; n < 24; n++) {
    const path = `/home/Zoë O'Brien/${"m".repeat(n)}/notes`, summary = { who: "Alpha", verb: "run a command", shortened: true, preview: { kind: "lines" as const, lines: [`mv "${path}" "${path}-old"`], hidden: 0, mono: true, shell: true as const } };
    out.push({ name: `field preview, a path of ${path.length}`, kind: "field", html: summaryFieldPage({ cardId: "card_x", token: TOKEN, field: "preview", summary }) });
    out.push({ name: `field always, a path of ${path.length}`, kind: "field", html: summaryFieldPage({ cardId: "card_x", token: TOKEN, field: "always", always: `Always allow commands that change files in ${path}` }) });
  }
  return out.map((c) => ({ ...c, name: `${app}: ${c.name}` }));
}

interface Measured { name: string; classic: boolean; error?: string; frame: { width: number; height: number }; scrollWidth: number; clientWidth: number; moved?: boolean; reports?: number; scrollHeight: number; clientHeight: number; innerWidth: number; innerHeight: number; buttons: { left: number; top: number; right: number; bottom: number }[] }

describe.if(enabled)("a sealed page never overflows its frame and never shows a scroll bar (real Electron, offscreen)", () => {
  test("every button kind, label, language and font size; the own card; with and without classic scroll bars", () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-sealed-layout-"));
    try {
      // Both apps' copies of the sealed pages (MOSS keeps its own, apps/moss/src/main/sealed-pages.ts).
      const all = [...cases("MOSS Code", codePages), ...cases("MOSS", mossPages as unknown as typeof codePages)];
      // The cases go to the real Electron in SHARDS runs of their own, each with the whole time a run of all of them used to have: the work is about 180 s
      // on a healthy runner (a Linux one, run 46885691807), so one process with 240 s was out of time on a loaded macOS one (runs 46834244436 and
      // 46885691807: "timed out" at 240 s, the output file never written, the tail of the log all GPU lines). Every case is measured as before; a shard that
      // is not done says its exit status and the first and last of what it printed, without the GPU lines.
      const got: Measured[] = [];
      for (let i = 0; i < SHARDS; i++) {
        const mine = all.filter((_, j) => j % SHARDS === i);
        const input = join(dir, `in${i}.json`);
        const out = join(dir, `out${i}.json`);
        writeFileSync(input, JSON.stringify({ cases: mine, own: { width: 440, minHeight: 190, maxHeight: 560 } }));
        const env: NodeJS.ProcessEnv = { ...process.env, MOSS_LAYOUT_IN: input, MOSS_LAYOUT_OUT: out };
        delete env.ELECTRON_RUN_AS_NODE;
        const r = spawnSync(electron(), [`--user-data-dir=${join(dir, `user-data${i}`)}`, join(import.meta.dir, "sealed-layout", "main.mjs")], { env, encoding: "utf8", timeout: 240_000, killSignal: "SIGKILL" });
        const printed = `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter((l) => !/shared_image_manager|ProduceMemory/.test(l)).join("\n");
        expect(existsSync(out), `shard ${i + 1} of ${SHARDS}: status ${String(r.status)}, signal ${String(r.signal)}${r.error !== undefined ? `, ${r.error.message}` : ""}\n${printed.length > 3000 ? `${printed.slice(0, 1200)}\n...\n${printed.slice(-1800)}` : printed}`).toBe(true);
        got.push(...(JSON.parse(readFileSync(out, "utf8")) as Measured[]));
      }
      expect(got).toHaveLength(all.length * 2);
      const faults: string[] = [];
      for (const m of got) {
        const at = `${m.name}${m.classic ? " (classic bars)" : ""}`;
        if (m.error !== undefined) { faults.push(`${at}: ${m.error}`); continue; }
        // No scroll bar takes any room, either way.
        if (m.clientWidth !== m.innerWidth || m.clientHeight !== m.innerHeight) faults.push(`${at}: a scroll bar takes room (client ${m.clientWidth}x${m.clientHeight} of ${m.innerWidth}x${m.innerHeight})`);
        // A field's height stands still: a page that says another one again and again makes its card jump, and no button on it can be pressed.
        if ((m.reports ?? 0) > 0) faults.push(`${at}: its size doesn't settle (${m.reports} more in 0.4 s)`);
        // A card's answers stand still when a press is told something, and a plugin's card ends at them (three answers leave its words no room beside them: a line under them is kept for those).
        if (m.moved === true) faults.push(`${at}: its answers move when a press is told something`);
        if (m.name.includes("a plugin's") && m.innerHeight - Math.max(...m.buttons.map((b) => b.bottom)) > 16) faults.push(`${at}: it doesn't end at its answers (${JSON.stringify(m.buttons)} of ${m.innerHeight})`);
        // Nothing overflows sideways.
        if (m.scrollWidth > m.clientWidth) faults.push(`${at}: overflows sideways (${m.scrollWidth} > ${m.clientWidth})`);
        // A button page fits its frame whole; an own card may run taller than its window (the window's own cap), never wider.
        if (!m.name.includes(": own") && m.scrollHeight > m.clientHeight) faults.push(`${at}: overflows its frame (${m.scrollHeight} > ${m.clientHeight}, frame ${m.frame.width}x${m.frame.height})`);
        // Every sealed button shows whole inside the page's visible area.
        for (const b of m.buttons) if (b.left < 0 || b.top < 0 || b.right > m.clientWidth + 0.5 || b.bottom > m.clientHeight + 0.5) faults.push(`${at}: a button isn't whole in view (${JSON.stringify(b)} in ${m.clientWidth}x${m.clientHeight})`);
      }
      expect(faults, faults.slice(0, 30).join("\n")).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, SHARDS * 240_000 + 60_000);
});

// The page of a card that waits while the look changes: its frame has no ground of its own at any moment of it, whichever of the two is told first, the
// window or the page. (Where the frame and its page don't declare one colour scheme, Chromium lays an opaque ground behind the page, and it can stay.)
describe.if(enabled)("a waiting card's page has the card's ground while the look changes (real Electron, offscreen)", () => {
  test("in both looks, both ways, the window told first and the page told first", () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-sealed-look-"));
    try {
      // The frame's own scheme, as the plugin SDK's SealedFrame gives it.
      const sdk = readFileSync(join(root, "../../packages/plugin-sdk/src/ui/index.tsx"), "utf8");
      const frame = /const style: CSSProperties = \{ border: "none", display: "block", colorScheme: "([a-z ]+)" \}/.exec(sdk)?.[1];
      expect(frame).toBeDefined();
      // The page as the app makes it: in the look the app draws in at that moment.
      const made = (look: "dark" | "light", text = "Allow?") => {
        codePages.SEALED_LOOK_NOW.read = () => look;
        try { return codePages.fieldPage({ cardId: "card_x", token: TOKEN, field: "title", value: { type: "text", text }, titled: true }); } finally { delete codePages.SEALED_LOOK_NOW.read; }
      };
      const DARK = "rgb(242, 242, 242)", LIGHT = "rgb(31, 31, 31)";
      const looks: { name: string; window: "dark" | "light"; then?: string; before?: string; told?: string; text: string; long?: true }[] = [
        { name: "longer than its frame, in dark", window: "dark", told: "dark", text: DARK, long: true },
        { name: "longer than its frame, in light", window: "light", told: "light", text: LIGHT, long: true },
        { name: "came in dark", window: "dark", told: "dark", text: DARK },
        { name: "came in light", window: "light", told: "light", text: LIGHT },
        { name: "light to dark, both told", window: "light", before: "light", then: "dark", told: "dark", text: DARK },
        { name: "dark to light, both told", window: "dark", before: "dark", then: "light", told: "light", text: LIGHT },
        { name: "light to dark, the page told first", window: "light", before: "light", told: "dark", text: DARK },
        { name: "dark to light, the page told first", window: "dark", before: "dark", told: "light", text: LIGHT },
        { name: "light to dark, the window told first", window: "light", before: "light", then: "dark", text: LIGHT },
        { name: "dark to light, the window told first", window: "dark", before: "dark", then: "light", text: DARK },
        { name: "a page just made, told nothing yet, in dark", window: "dark", text: DARK },
        { name: "a page just made, told nothing yet, in light", window: "light", text: LIGHT },
      ];
      const input = join(dir, "in.json"), out = join(dir, "out.json");
      writeFileSync(input, JSON.stringify({ cases: looks.map((l) => ({ ...l, kind: "look", frame, html: made(l.window, l.long ? "Words that go on for longer than their place. ".repeat(60) : undefined) })) }));
      const env: NodeJS.ProcessEnv = { ...process.env, MOSS_LAYOUT_IN: input, MOSS_LAYOUT_OUT: out };
      delete env.ELECTRON_RUN_AS_NODE;
      const r = spawnSync(electron(), [`--user-data-dir=${join(dir, "user-data")}`, join(import.meta.dir, "sealed-layout", "main.mjs")], { env, encoding: "utf8", timeout: 120_000, killSignal: "SIGKILL" });
      expect(existsSync(out), `status ${String(r.status)}, signal ${String(r.signal)}\n${`${r.stdout ?? ""}${r.stderr ?? ""}`.slice(-2000)}`).toBe(true);
      const got = JSON.parse(readFileSync(out, "utf8")) as { name: string; error?: string; inside: number[]; beside: number[]; clear: number; text: string }[];
      expect(got.map((g) => g.name)).toEqual(looks.map((l) => l.name));
      const faults = got.flatMap((g, i) => {
        if (g.error !== undefined) return [`${g.name}: ${g.error}`];
        const apart = Math.max(...g.inside.map((v, j) => Math.abs(v - g.beside[j]!)));
        return [
          // The window's own ground was drawn at all (#336699, whatever the screen's profile makes of it: blue the strongest, red the weakest).
          ...(g.beside[2]! > g.beside[1]! && g.beside[1]! > g.beside[0]! ? [] : [`${g.name}: the window's ground reads ${g.beside.join(",")}`]),
          // A scroll bar's track is clear: only its handle is drawn over the card. (A long page's words may stand where the ground is read.)
          ...(looks[i]!.long && g.clear < 0.25 ? [`${g.name}: its scroll bar covers the card (${Math.round(g.clear * 100)} % of its place is the card's ground)`] : []),
          ...(apart > 2 && !looks[i]!.long ? [`${g.name}: the frame's ground is ${g.inside.join(",")} on ${g.beside.join(",")}`] : []),
          ...(g.text === looks[i]!.text ? [] : [`${g.name}: the words are ${g.text}, not ${looks[i]!.text}`]),
        ];
      });
      expect(faults, faults.join("\n")).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 180_000);
});

// A button that comes into its place as the app looks whether it shows (a card sliding in on a busy machine) is not taken away for a fifth of a second; one
// that is covered, and one whose frame has no room, are hidden and shown again as they were.
describe.if(ci)("a card's button that hasn't said it shows yet (real Electron, offscreen)", () => {
  test("one that is about to is left alone and never goes again; a covered one and one with no room have their frame shown again", async () => {
    const got = await redrawRun(electron(), 30);
    const seen = `${got.printed}\n${JSON.stringify(got.rounds.slice(0, 6))}`;
    expect([got.signal, got.status, got.rounds.length], seen).toEqual([null, 0, 30]);
    const of = (kind: string) => got.rounds.filter((r) => r.kind === kind);
    expect(of("slides").filter((r) => !["reads itself", "settled"].includes(r.did) || r.went || !r.said.at(-1)!.endsWith("shows")), seen).toEqual([]);
    for (const kind of ["covered", "no room"]) expect(of(kind).filter((r) => r.did !== "hidden" || r.back !== "" || r.said.some((x) => x.endsWith("shows"))), seen).toEqual([]);
  }, 200_000);
});

// The app's own card window is put away (its card's buttons are in sight again) while it is about to be shown: at once, a few milliseconds before, or as its
// contents go. `isDestroyed()` is still false then. On CI alone: these windows are really shown.
describe.if(ci)("a card window put away as it comes (real Electron)", () => {
  test("the app lives, a window put away is never shown, and a card that isn't put away is, as tall as its page", async () => {
    const got = await closingRun(electron(), 240);
    const seen = `the last thing written: ${got.last}\n${got.printed}`;
    expect([got.signal, got.status], seen).toEqual([null, 0]);
    expect(got.rounds, seen).toHaveLength(240);
    expect(got.rounds.filter((r) => r.ended !== true), seen).toEqual([]);
    expect(got.rounds.filter((r) => r.when !== "stays" && (r.shown === true || r.known !== ""))).toEqual([]);
    expect(got.rounds.filter((r) => r.when === "stays" && (r.shown !== true || r.visible !== true || r.height !== 330))).toEqual([]);
  }, 260_000);
});

// The island's card comes in on a spring that swings past its size and back. Its content is whole well before the shape rests: from then on its buttons show.
describe.if(ci)("a card's button while the island's card settles (real Electron, offscreen)", () => {
  test("once it shows it never goes again, moment by moment and played forty times", async () => {
    const got = await settlingRun(electron(), 40);
    const seen = `${got.printed}\nwent: ${got.cards.filter((c) => c.went).length} of ${got.cards.length}, the steps ${JSON.stringify(got.cards[0])}`;
    expect([got.signal, got.status, got.cards.length], seen).toEqual([null, 0, 41]);
    expect(got.cards.filter((c) => !c.came || c.went || !c.ends), seen).toEqual([]);
  }, 200_000);
});

// A card that asks has its question and its answers in the window, whatever else waits: the newest one, in Settings and over the window, in both apps.
describe.if(enabled)("a card's answers are in sight (real Electron, offscreen)", () => {
  test("alone or with others that wait, in a large and the smallest window, also once its height changes: from its question to its answers it is in the window, and a press there reaches it", async () => {
    const got = await sightRun(electron());
    expect([got.signal, got.status, got.seen.length], got.printed).toEqual([null, 0, CASES.length * SIZES.length]);
    const faults = got.seen.filter((p) => p.error !== undefined || !p.asked.includes(p.cards.at(-1)!.id) || p.top < 0 || p.bottom - p.top < 60 || p.bottom > p.window || !p.reached)
      .map((p) => `${p.app}, ${p.layer}, ${p.size.join("x")}, ${p.cards.map((c) => `${c.id} ${c.high.join(" then ")}`).join(" + ")}: ${p.error ?? `asked ${p.asked.join()}, from ${Math.round(p.top)} to ${Math.round(p.bottom)} of ${p.window}, ${p.reached ? "reached" : "not reached"}`}`);
    expect(faults, faults.join("\n")).toEqual([]);
    // MOSS Code asks one at a time.
    expect(got.seen.filter((p) => p.app === "code" && p.asked.length !== 1)).toEqual([]);
  }, 300_000);
});
