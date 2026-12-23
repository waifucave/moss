// The folder card's answer row, laid out in a real Electron (offscreen, never shown; test/sealed-layout/main.mjs `asRow`): the island's and the
// pill's own markup (their real card components, with a stand-in kit that puts one frame per sealed button where the SDK would) and their own
// stylesheet, the core's real button pages in the frames, each frame sized by the page's own report as the plugin SDK sizes it. happy-dom does
// no layout, so only this can say a row fits: with the longest label the engine can send, at the island's and the pill's card width, in a small,
// the default and a large font, in both apps' pages, no button's edge is outside the card, none is covered, each is its own option, and the two
// approvals differ in look and words. It runs where the layout test runs (CI with MOSS_UI_TESTS=1, or MOSS_UI_LOCAL_ELECTRON).
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { isSecondaryApprove } from "@waifucave/moss-protocol";
import { shortFolder } from "../../../packages/core/src/approvals/edit-folders";
import * as codePages from "../src/main/sealed-pages";
import * as mossPages from "../../moss/src/main/sealed-pages";
import { SealedCardContent } from "../../../plugins/moss/plugins/island/src/ui/CardContent";
import { ISLAND_CSS } from "../../../plugins/moss/plugins/island/src/ui/styles";
import { ISLAND_CARD_SOURCES, resolveCardTokens as islandTokens, SealedCardIdProvider as IslandId, SealedKitContext as IslandKit, type SealedCardKit as IslandKitType } from "../../../plugins/moss/plugins/island/src/ui/sealed";
import { ISLAND } from "../../../plugins/moss/plugins/island/src/model/geometry";
import { sealedButtons as islandButtons, type ApprovalCard as IslandCard } from "../../../plugins/moss/plugins/island/src/model/cards";
import { SealedCardBody } from "../../../plugins/moss/plugins/pill/src/ui/Card";
import { PILL_CSS } from "../../../plugins/moss/plugins/pill/src/ui/styles";
import { PILL_CARD_SOURCES, resolveCardTokens as pillTokens, SealedCardIdProvider as PillId, SealedKitContext as PillKit, type SealedCardKit as PillKitType } from "../../../plugins/moss/plugins/pill/src/ui/sealed";
import { PILL } from "../../../plugins/moss/plugins/pill/src/model/metrics";
import { sealedButtons as pillButtons, type ApprovalCard as PillCard } from "../../../plugins/moss/plugins/pill/src/model/cards";

const root = join(import.meta.dir, "..");
const ci = process.env.CI === "true" && process.env.MOSS_UI_TESTS === "1";
const localElectron = process.env.MOSS_UI_LOCAL_ELECTRON;
const enabled = ci || (localElectron !== undefined && localElectron !== "");

function electron(): string {
  if (localElectron !== undefined && localElectron !== "") {
    if (process.platform === "darwin") {
      const v = spawnSync("plutil", ["-extract", "LSBackgroundOnly", "raw", join(dirname(dirname(localElectron)), "Info.plist")], { encoding: "utf8" });
      if (v.status !== 0 || v.stdout.trim() !== "true") throw new Error("MOSS_UI_LOCAL_ELECTRON is not a background-only Electron");
    }
    return localElectron;
  }
  return createRequire(join(root, "package.json"))("electron") as string;
}

const TOKEN = "t".repeat(43);
const ONCE = "Just this change";
const FOLDER_HEAD = "Let its file tools change files in ";
// What the engine can send: a folder's last two parts ("…/work/proj"), and the longest `shortFolder` makes (100 characters, one unbroken run).
const LABELS: Record<string, string> = {
  typical: `${FOLDER_HEAD}${shortFolder("/Users/someone/work/proj")}`,
  longest: `${FOLDER_HEAD}${shortFolder(`/Users/someone/${"a".repeat(80)}/${"b".repeat(90)}`)}`,
  spaced: `${FOLDER_HEAD}${shortFolder(`/Users/someone/${"my project ".repeat(6).trim()}/${"final report ".repeat(6).trim()}`)}`,
};
const FONTS: Record<string, string | undefined> = { small: "11px", default: undefined, large: "24px" };
const DENY = "Deny";
const META = [{ id: "once", kind: "approve" as const }, { id: "folder", kind: "approve" as const }, { id: "deny", kind: "deny" as const }];
const WORDS: Record<string, string> = { once: ONCE, deny: DENY };

type Plan = readonly { approve: boolean; option?: string; look: "label" | "check" | "cross" | "open" }[];

/** A stand-in for the SDK's frames: the SDK's `Approve` and `Deny` ARE the frame (an iframe straight inside the slot), unsized until its page reports. */
function frame(option: string | undefined, look: string, approve: boolean): ReactElement {
  return <iframe data-moss-sealed={`button:${option ?? (approve ? "approve" : "deny")}`} data-look={look} style={{ border: "none", display: "block", width: 0, height: 0 }} />;
}
function stand(Id: typeof IslandId | typeof PillId): IslandKitType & PillKitType {
  return {
    Card: ({ id, className, children }) => <Id id={id}><div className={className} data-sealed-card={id}>{children}</div></Id>,
    Field: ({ name, className }) => <span className={className} data-field={name}>{name}</span>,
    Approve: ({ option, look = "label" }) => frame(option, look, true),
    Deny: ({ option, look = "label" }) => frame(option, look, false),
  } as IslandKitType & PillKitType;
}

interface Case { name: string; kind: "row"; host: string; pages: Record<string, string>; inner: { left: number; right: number }; labels: Record<string, string> }
type Pages = typeof codePages;

function pagesFor(p: Pages, plan: Plan, labels: Record<string, string>, tokens: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const b of plan) {
    const id = b.option!;
    out[id] = p.buttonPage({ cardId: "card_x", token: TOKEN, option: id, label: labels[id]!, kind: b.approve ? "approve" : "deny", look: b.look, ...(isSecondaryApprove(META, id) ? { secondary: true } : {}), tokens });
  }
  return out;
}

function cases(): Case[] {
  const out: Case[] = [];
  for (const [app, p] of Object.entries({ "MOSS Code": codePages, MOSS: mossPages as unknown as Pages })) {
    for (const [ln, folderLabel] of Object.entries(LABELS)) {
      const labels = { ...WORDS, folder: folderLabel };
      for (const [fn, size] of Object.entries(FONTS)) {
        const font: Record<string, string> = size === undefined ? {} : { "card.font.size": size };
        // The island: a tool call's card (its summary line, then the answer row) and any other approval (its words beside the buttons).
        for (const tool of [true, false]) {
          const card: IslandCard = { id: "card_x", kind: "approval", source: { id: "alpha", name: "Alpha" }, issuedAt: 0, tool, options: META };
          const markup = renderToStaticMarkup(<IslandKit.Provider value={stand(IslandId)}><SealedCardContent card={card} /></IslandKit.Provider>);
          const host = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#000;color:#fff;font:13px system-ui}</style><style>${ISLAND_CSS}</style></head><body><div id="card" style="box-sizing:border-box;width:${ISLAND.cardWidth}px;padding:${ISLAND.cardPadding}px">${markup}</div></body></html>`;
          out.push({ name: `${app}: island ${tool ? "tool card" : "approval"}, ${ln} label, ${fn} font`, kind: "row", host, pages: pagesFor(p, islandButtons(card), labels, { ...islandTokens(ISLAND_CARD_SOURCES, () => ""), ...font }), inner: { left: ISLAND.cardPadding, right: ISLAND.cardWidth - ISLAND.cardPadding }, labels });
        }
        const pill: PillCard = { id: "card_x", kind: "approval", source: { id: "alpha", name: "Alpha" }, options: META };
        const markup = renderToStaticMarkup(<PillKit.Provider value={stand(PillId)}><SealedCardBody card={pill} /></PillKit.Provider>);
        const host = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#000;color:#fff;font:13px system-ui}</style><style>${PILL_CSS}</style></head><body><div id="card" style="box-sizing:border-box;width:${PILL.cardWidth}px">${markup}</div></body></html>`;
        out.push({ name: `${app}: pill, ${ln} label, ${fn} font`, kind: "row", host, pages: pagesFor(p, pillButtons(pill), labels, { ...pillTokens(PILL_CARD_SOURCES, () => ""), ...font }), inner: { left: 18, right: PILL.cardWidth - 18 }, labels });
      }
    }
  }
  return out;
}

/** Each app's own card page (the window the card opens in, 440 wide) with the three answers and each longest label. */
interface OwnCase { name: string; kind: "own"; html: string; labels: Record<string, string> }
function ownCases(): OwnCase[] {
  const out: OwnCase[] = [];
  for (const [app, p] of Object.entries({ "MOSS Code": codePages, MOSS: mossPages as unknown as Pages })) {
    for (const [ln, folderLabel] of Object.entries(LABELS)) {
      const labels: Record<string, string> = { ...WORDS, folder: folderLabel };
      const options = META.map((o) => ({ ...o, label: labels[o.id]! }));
      out.push({ name: `${app}: own card, ${ln} label`, kind: "own", labels, html: p.ownCardPage({ cardId: "card_x", token: TOKEN, origin: "user", issuedAt: 0, expiresAt: null, fields: { title: { type: "text", text: "Edit a file?" } }, options }) });
    }
  }
  return out;
}

interface Box { left: number; top: number; right: number; bottom: number }
interface Measured {
  name: string; classic: boolean; error?: string;
  buttons?: (Box & { option: string; background: string; text: string })[]; scrollWidth: number; clientWidth: number; innerWidth: number;
  card: Box; frames: (Box & { id: string; hit: boolean })[];
  inside: { option: string; text: string; background: string; color: string; button: Box; scrollWidth: number; clientWidth: number; scrollHeight: number; clientHeight: number }[];
}

describe("the answer row's own markup", () => {
  test("every case builds one frame per option, the primary last, and says the row has several approves", () => {
    for (const c of cases()) {
      const ids = [...c.host.matchAll(/data-moss-sealed="button:([a-z]+)"/g)].map((m) => m[1]);
      expect(ids, c.name).toEqual(["folder", "deny", "once"]);
      expect(c.host, c.name).toContain("data-multi");
      expect(Object.keys(c.pages).sort(), c.name).toEqual(["deny", "folder", "once"]);
    }
  });
});

describe.if(enabled)("a card with two approvals fits its card, in the island and the pill (real Electron, offscreen)", () => {
  test("no button outside the card or covered, each its own option, the two approvals differ in look and words", () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-card-row-"));
    try {
      const all: (Case | OwnCase)[] = [...cases(), ...ownCases()];
      const input = join(dir, "in.json");
      const out = join(dir, "out.json");
      writeFileSync(input, JSON.stringify({ cases: all, own: { width: 440, minHeight: 190, maxHeight: 560 } }));
      const env: NodeJS.ProcessEnv = { ...process.env, MOSS_LAYOUT_IN: input, MOSS_LAYOUT_OUT: out };
      delete env.ELECTRON_RUN_AS_NODE;
      const r = spawnSync(electron(), [`--user-data-dir=${join(dir, "user-data")}`, join(import.meta.dir, "sealed-layout", "main.mjs")], { env, encoding: "utf8", timeout: 280_000, killSignal: "SIGKILL" });
      expect(existsSync(out), `${r.stdout ?? ""}${r.stderr ?? ""}`.slice(-3000)).toBe(true);
      const got = JSON.parse(readFileSync(out, "utf8")) as Measured[];
      // Each case once (a row has no classic-bars pass: its frames' pages are measured by sealed-layout.test.ts both ways).
      expect(got).toHaveLength(all.length + all.filter((x) => x.kind === "own").length);
      const faults: string[] = [];
      for (const m of got) {
        const found = all.find((x) => x.name === m.name)!;
        const at = `${m.name}${m.classic ? " (classic bars)" : ""}`;
        if (m.error !== undefined) { faults.push(`${at}: ${m.error}`); continue; }
        if (found.kind === "own") {
          // The card's own page: the three answers, the narrow one last and at the trailing end, each whole in the window, none covering another, the wider grant
          // neither the accent of the narrow answer nor the grey of the Deny.
          const bs = m.buttons ?? [];
          if (bs.map((b) => b.option).join() !== "folder,deny,once") { faults.push(`${at}: the buttons are ${bs.map((b) => b.option).join()}`); continue; }
          if (m.scrollWidth > m.clientWidth) faults.push(`${at}: overflows sideways`);
          for (const b of bs) if (b.left < 0 || b.right > m.clientWidth + 0.5) faults.push(`${at}: ${b.option} is outside the window (${b.left}..${b.right} of ${m.clientWidth})`);
          const [folderB, denyB, onceB] = bs as [typeof bs[number], typeof bs[number], typeof bs[number]];
          if (onceB.right < folderB.right - 1 || onceB.right < denyB.right - 1 || onceB.bottom < folderB.bottom - 4) faults.push(`${at}: "once" is not last`);
          for (const [x, y] of [[onceB, folderB], [onceB, denyB], [folderB, denyB]] as const) if (x.background === y.background && x.text !== y.text) faults.push(`${at}: ${x.option} and ${y.option} look alike (${x.background})`);
          continue;
        }
        const c = found;
        const byId = new Map(m.frames.map((f) => [f.id.replace(/^button:/, ""), f]));
        if ([...byId.keys()].sort().join() !== "deny,folder,once") { faults.push(`${at}: frames ${[...byId.keys()].join(",")}`); continue; }
        for (const f of m.frames) {
          // Inside the card's own padding, sideways, and never above the card.
          if (f.left < m.card.left + c.inner.left - 0.5 || f.right > m.card.left + c.inner.right + 0.5 || f.top < m.card.top - 0.5) faults.push(`${at}: ${f.id} is outside its card (${JSON.stringify(f)} in ${JSON.stringify(m.card)})`);
          // And inside it from below: a wrapped label's frame is taller than the slot a circle gets.
          if (f.bottom > m.card.bottom + 0.5) faults.push(`${at}: ${f.id} is below its card (${f.bottom} > ${m.card.bottom})`);
          if (!f.hit) faults.push(`${at}: ${f.id} is covered at its centre`);
          if (f.right - f.left < 24 || f.bottom - f.top < 24) faults.push(`${at}: ${f.id} is smaller than 24 px`);
        }
        // No two frames overlap.
        const list = [...m.frames];
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
          const a = list[i]!; const b = list[j]!;
          if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) faults.push(`${at}: ${a.id} overlaps ${b.id}`);
        }
        // The narrow answer is at the trailing end, the lowest and the rightmost: the primary place.
        const once = byId.get("once")!;
        for (const f of m.frames) if (f !== once && (once.right < f.right - 1 || once.bottom < f.bottom - 4)) faults.push(`${at}: "once" is not last (at ${once.right},${once.bottom}; ${f.id} at ${f.right},${f.bottom})`);
        // Inside each frame: the whole button in view, nothing overflowing, the whole label there, the end of the folder included.
        const inside = new Map(m.inside.map((i) => [i.option, i]));
        for (const [id, label] of Object.entries(c.labels)) {
          const i = inside.get(id);
          if (i === undefined) { faults.push(`${at}: no page for ${id}`); continue; }
          if (i.scrollWidth > i.clientWidth || i.scrollHeight > i.clientHeight) faults.push(`${at}: ${id}'s page overflows its frame`);
          if (i.button.left < 0 || i.button.top < 0 || i.button.right > i.clientWidth + 0.5 || i.button.bottom > i.clientHeight + 0.5) faults.push(`${at}: ${id}'s button isn't whole in its frame`);
          if (id !== "deny" && i.text.replace(/\s+/g, " ") !== label.replace(/\s+/g, " ")) faults.push(`${at}: ${id}'s words are not the label whole (${i.text})`);
        }
        const a = inside.get("once");
        const b = inside.get("folder");
        if (a !== undefined && b !== undefined && (a.background === b.background || a.text === b.text)) faults.push(`${at}: the two approvals look alike (${a.background} / ${b.background})`);
      }
      expect(faults, faults.slice(0, 30).join("\n")).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 300_000);
});
