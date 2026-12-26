// Each fixture is a newer writer's document. Exercise the reader, change one thing this
// version understands, then look again as the writer, including the parts the reader hid.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileRuleStore, savedRulesPath } from "../../approvals/rule-store";
import { ruleKeyHash } from "../../approvals/strings";
import { saveAnswerEverywhere, SavedAnswerRefused } from "../../agent/saved-answers";
import { FileAnswerLedger, FileSelfStateStore, selfStatePath, usedAnswersPath, usedCardsPath } from "../../computers/store";
import { pausedFile, readPaused, syncedPause } from "../../bots/gate";
import { userLayerFile } from "../../bots/paths";
import { UserLayerStore } from "../../bots/user-layer";
import { SyncedListSchema } from "../../registry/synced-schema";
import { parseRoutine, patchRoutine } from "../../routines/file";
import { KeptStore, newKeptId } from "../../sessions/kept-files/store";
import { SessionIcons, sessionIconsPath } from "../../sessions/session-icons";
import { fileRecordStore } from "../../settings-list/wiring";
import { recordEntries, toRule } from "../../settings-list/service";
import { sessionIconsRecordSource } from "../icons";

const homes: string[] = [];
const home = () => { const h = mkdtempSync(join(tmpdir(), "moss-versions-")); homes.push(h); return h; };
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });
const write = (p: string, value: unknown) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, JSON.stringify(value)); };
const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const extra = { style: "later", rows: [{ next: 1 }] };

test("an unknown environment level is read-only and a rename leaves the original choice on disk", () => {
  const path = selfStatePath(home()), store = new FileSelfStateStore(path);
  write(path, { name: "Studio", level: "later", extra });
  const before = store.load();
  expect(before.level).toBe("read-only");
  store.save({ ...before, name: "Study" });
  expect(read(path)).toEqual({ name: "Study", level: "later", extra });
  store.save({ ...before, name: "Study" }, true);
  expect(read(path).level).toBe("read-only");
});

for (const [label, pathOf] of [["card", usedCardsPath], ["answer", usedAnswersPath]] as const) {
  test(`a used ${label} stays used and a new claim preserves the ledger's other fields`, () => {
    const path = pathOf(home());
    write(path, { used: { first: 1 }, extra });
    const ledger = new FileAnswerLedger(path, { now: () => 2 });
    expect(ledger.claim("first")).toBe(false);
    expect(ledger.claim("second")).toBe(true);
    expect(read(path)).toEqual({ used: { first: 1, second: 2 }, extra });
  });
}

test("a runtime answer in an unfamiliar form is left intact", () => {
  const h = home(), path = join(h, "sdk", "settings.json"), doc = { permissions: { allow: [extra] } };
  write(path, doc);
  expect(() => saveAnswerEverywhere(h, "Edit")).toThrow(SavedAnswerRefused);
  expect(read(path)).toEqual(doc);
});

test("the settings list keeps the original text, new rows and metadata, with unfamiliar rules local only", async () => {
  const h = home(), path = join(h, "settings", "settings-lists.json");
  const text = JSON.stringify([{ nextKind: 1 }]), store = fileRecordStore(h);
  const doc = { studio: { text, at: 1, extra }, next: extra };
  write(path, doc);
  const all = store.read();
  expect(recordEntries(all.studio!.text)).toEqual([]);
  expect(toRule("later")).toBe("here");
  await store.write({ ...all, laptop: { text: "[]", at: 2 } });
  expect(read(path)).toMatchObject(doc);
});

test("a bot's local overrides keep the fields they cannot show even when the last visible one is cleared", () => {
  const h = home(), path = userLayerFile(h, "nova");
  write(path, { userLayer: 1, bot: "nova", extra, fields: { theme: "light", next: extra } });
  const old = new UserLayerStore(h);
  expect(old.get("nova")).toEqual({ theme: "light" });
  old.set("nova", { theme: null });
  expect(read(path)).toEqual({ userLayer: 1, bot: "nova", extra, fields: { next: extra } });
});

test("only the pause switch travels and an edit keeps the rest of the file", () => {
  const h = home(), path = pausedFile(h);
  write(path, { paused: true, extra });
  syncedPause({ home: h, now: () => 2, bots: () => undefined }).set(false);
  expect(readPaused(path)).toEqual({ paused: false });
  expect(read(path)).toEqual({ paused: false, extra, at: 2 });
});

test("a routine edit leaves new frontmatter and triggers in place and an unfamiliar level cannot run", () => {
  const text = "---\nid: r_laterone\nname: Start\nextra: later\ntriggers:\n  - type: later\n    next: 3\n---\nGo\n";
  const edit = patchRoutine(text, "file", { name: "Again" });
  expect(edit.ok && edit.text).toContain("extra: later\ntriggers:\n  - type: later\n    next: 3");
  const next = patchRoutine(text.replace("extra: later", "missed: later\noffline: later"), "file", { name: "Again" });
  expect(next.ok && next.routine).toMatchObject({ missed: "skip", offline: "wait" });
  expect(next.ok && next.text).toContain("missed: later\noffline: later");
  expect(parseRoutine(text.replace("extra: later", "level: later"), "file", true).ok).toBe(false);
});

test("unfamiliar icon names travel and an unreadable neighbour is not a removal", async () => {
  const path = sessionIconsPath(home());
  write(path, { c_later: extra, c_known: "new-symbol" });
  const icons = new SessionIcons(path), source = sessionIconsRecordSource(icons);
  expect(source.encode((await source.read("c_known"))!)).toBe('"new-symbol"');
  expect(() => icons.read("c_later")).toThrow();
  icons.set("c_known", "leaf");
  expect(read(path)).toEqual({ c_later: extra, c_known: "leaf" });
});

test("the plugin list carries extra fields but accepts only known scopes", () => {
  const value = { v: 1, source: "bundled", enabled: true, rank: 0, extra } as const;
  const doc = { v: 1, extra, plugins: { notes: { extra, value } } } as const;
  expect(SyncedListSchema.parse(doc)).toEqual(doc);
  expect(SyncedListSchema.safeParse({ ...doc, plugins: { notes: { value: { ...value, scopes: { notes: "later" } } } } }).success).toBe(false);
});

test("a newer saved answer stays on disk without counting as an approval here", () => {
  const h = home(), path = savedRulesPath(h);
  const rule = { keyHash: ruleKeyHash("example"), display: "Example", computers: ["Studio"], cardId: "a", savedAt: 1 };
  const later = { ...rule, condition: "later" };
  write(path, { version: 2, extra, rules: [later] });
  const old = fileRuleStore(h);
  expect(old.load()).toEqual([]);
  old.save([rule]);
  expect(read(path)).toEqual({ version: 2, extra, rules: [later, rule] });
  const other = { version: 3, rules: [{ kind: "later" }] };
  write(path, other);
  const again = fileRuleStore(h);
  expect(() => again.load()).toThrow();
  expect(() => again.save([])).toThrow();
  expect(read(path)).toEqual(other);
});

test("a library journal with a new operation stays in order across a startup that would compact it", async () => {
  const h = home(), path = join(h, "library", "kept.jsonl"), id = newKeptId();
  const sha = "a".repeat(64), file = join(h, "library", "files", "aa", sha);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, "x");
  const kept = { id, sha, name: "one", at: 1, size: 1, by: "later", from: "Studio", extra };
  const lines = JSON.stringify({ drop: newKeptId() }) + "\n";
  const text = lines.repeat(201) + JSON.stringify({ later: extra }) + "\n" + JSON.stringify({ kept }) + "\n";
  writeFileSync(path, text);
  const store = new KeptStore({ home: h, now: () => 2, self: () => "Studio" });
  await store.ready;
  expect(store.get(id)).toEqual(kept);
  expect(readFileSync(path, "utf8")).toBe(text);
});
