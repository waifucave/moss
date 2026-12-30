// Words said in a session, found from its log (said.ts, `session.search`).
import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plainWords } from "@waifucave/moss-plugin-sdk/plain";
import { SaidWords, snippetOf, wordsOf, type SaidSession } from "../said";

const dirs: string[] = [];
const open: SaidWords[] = [];
afterEach(() => { for (const s of open.splice(0)) s.close(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const folder = () => { const d = mkdtempSync(join(tmpdir(), "said-")); dirs.push(d); return d; };

let seq = 0;
const line = (body: object, ts = 1_000 + seq) => `${JSON.stringify({ ...body, seq: seq++, sessionId: "s", ts })}\n`;
const asked = (text: string, ts?: number) => line({ type: "input", input: { from: "user", text, device: "d1", sentAt: 1, clientMessageId: `m${seq}` }, disposition: "turn" }, ts);
const answered = (text: string, ts?: number) => line({ type: "driver", event: { type: "agent_text_end", reply: "r1", text } }, ts);
const printed = (text: string) => line({ type: "driver", event: { type: "tool_result", callId: "c", output: text } });

const words = (sessions: SaidSession[] | (() => SaidSession[]), o: { waitMs?: number; keepMs?: number; heldMax?: number } = {}) => {
  const s = new SaidWords({ sessions: typeof sessions === "function" ? sessions : () => [...sessions], waitMs: 5_000, ...o });
  open.push(s);
  return s;
};
const session = (dir: string, id: string, log: string, more: Partial<SaidSession> = {}): SaidSession => {
  const path = join(dir, `${id}.ndjson`);
  writeFileSync(path, log);
  return { id, kind: "coding", path, updatedAt: 1, ...more };
};

describe("words said in sessions", () => {
  test("a first match reaches the window while the reading continues, and the final answer has both sessions", async () => {
    const dir = folder();
    const s = words([session(dir, "a", asked("First lantern") + printed("x".repeat(300_000)), { updatedAt: 2 }), session(dir, "b", answered("Second lantern"))]);
    const early = await s.search("lántErn", 10, true);
    expect(early.reading).toBe(true);
    expect(early.hits.map(h => h.text)).toEqual(["First lantern"]);
    const refined = await s.search("first lantern", 10, true);
    expect(refined.reading).toBe(true);
    expect(refined.hits.map(h => h.text)).toEqual(["First lantern"]);
    const done = await s.search("lantern", 10, true);
    const complete = done.reading ? await s.search("lantern", 10) : done;
    expect(complete.reading).toBe(false);
    expect(complete.hits.map(h => h.session)).toEqual(["a", "b"]);
  });

  test("the person's messages and the agent's answers are found, the newest of each session, the lately used session first", async () => {
    const dir = folder();
    const first = seq;
    const s = words([
      session(dir, "a", asked("Make the lantern brighter", 10) + answered("The lantern is brighter now.", 20), { updatedAt: 5 }),
      session(dir, "b", asked("Where is the LANTERN drawn?", 30), { updatedAt: 9 }),
      session(dir, "c", asked("Nothing of the kind"), { updatedAt: 7 }),
    ]);
    expect((await s.search("lantern", 10)).hits).toEqual([
      { session: "b", seq: first + 2, at: 30, by: "person", text: "Where is the LANTERN drawn?" },
      { session: "a", seq: first + 1, at: 20, by: "agent", text: "The lantern is brighter now." },
    ]);
  });

  test("the longest message a person can send is found, whatever its script, and one after it too", async () => {
    // A million characters of three bytes each.
    const long = `${"あ".repeat(999_980)} lantern`;
    const s = words([session(folder(), "a", asked(long) + answered("The lantern is on."))]);
    const { hits, reading } = await s.search("lantern", 10);
    expect(reading).toBe(false);
    expect(hits.map((h) => h.by)).toEqual(["agent"]);
    expect((await s.search("あ lantern", 10)).hits.map((h) => h.by)).toEqual(["person"]);
  });

  test("every word has to be in one message, in any order, accents and capitals apart", async () => {
    const s = words([session(folder(), "a", asked("A table for the Café in Lisbon") + answered("Lisbon it is"))]);
    expect((await s.search("lisbon cafe", 5)).hits).toHaveLength(1);
    expect((await s.search("lisbon lantern", 5)).hits).toEqual([]);
    expect(await s.search("   ", 5)).toEqual({ hits: [], reading: false, cut: false });
  });

  test("a phrase in quotes is found as it stands, on a line's end and between marks too, and not where its words stand apart", async () => {
    const dir = folder();
    const s = words([
      session(dir, "a", asked("Open the harbour\nmap for me"), { updatedAt: 3 }),
      session(dir, "b", answered("The **harbour** map is drawn"), { updatedAt: 2 }),
      session(dir, "c", asked("A map of the harbour"), { updatedAt: 1 }),
    ]);
    const ids = async (q: string) => (await s.search(q, 5)).hits.map((h) => h.session);
    expect(await ids('"harbour map"')).toEqual(["a", "b"]);
    expect(await ids("“harbour map” drawn")).toEqual(["b"]);
    expect(await ids("「harbour map」drawn")).toEqual(["b"]);
    // As it is typed: the closing one isn't there yet.
    expect(await ids('"harbour m')).toEqual(["a", "b"]);
    expect(await ids("harbour map")).toEqual(["a", "b", "c"]);
  });

  test("a quote sign inside a word, a percent sign, a star and a backslash are what they are", async () => {
    const s = words([session(folder(), "a", asked('A 27" screen at 50% in C:\\Work with src/**/*.ts and (a|b)[0]'))]);
    for (const q of ['27"', "50%", "C:\\Work", "src/**/*.ts", "(a|b)[0]", '27" screen']) expect([q, (await s.search(q, 5)).hits.length]).toEqual([q, 1]);
    for (const q of ["5_%", "C:*Work", "[a-z]", "Work OR harbour", "NOT screen"]) expect([q, (await s.search(q, 5)).hits.length]).toEqual([q, 0]);
  });

  test("Japanese without spaces: a word of one sign, the voiced kana told apart, wide and narrow letters alike", async () => {
    const dir = folder();
    const s = words([
      session(dir, "bus", asked("明日のバスの時刻表を２０２６年版にして"), { updatedAt: 3 }),
      session(dir, "path", asked("設定のパスを直して"), { updatedAt: 2 }),
      session(dir, "lotus", asked("池のハスの写真"), { updatedAt: 1 }),
    ]);
    const ids = async (q: string) => (await s.search(q, 5)).hits.map((h) => h.session);
    expect(await ids("バス")).toEqual(["bus"]);
    expect(await ids("ハス")).toEqual(["lotus"]);
    expect(await ids("は")).toEqual([]);
    expect(await ids("ハ")).toEqual(["lotus"]);
    expect(await ids("池")).toEqual(["lotus"]);
    expect(await ids("2026")).toEqual(["bus"]);
    expect(await ids("ﾊﾞｽ")).toEqual(["bus"]);
    // As a Mac writes a file's name: the mark on its own.
    expect(await ids("バス".normalize("NFD"))).toEqual(["bus"]);
    expect(await ids("時刻表　２０２６")).toEqual(["bus"]);
  });

  test("a bot's message is found by its corrected words, and one it took back not at all", async () => {
    const sent = (text: string) => line({ type: "driver", event: { type: "assistant_message", threadId: "main", text } });
    const at = seq, log = sent("The lantern is blue") + sent("The harbour is closed") + line({ type: "driver", event: { type: "message_changed", threadId: "main", message: "m1-aaaaa", of: at, text: "The lantern is green" } }) + line({ type: "driver", event: { type: "message_taken_back", threadId: "main", message: "m2-aaaaa", of: at + 1, orders: [at + 1] } });
    const s = words([session(folder(), "a", log, { kind: "bot" })]);
    expect((await s.search("lantern", 5)).hits.map((h) => h.text)).toEqual(["The lantern is green"]);
    expect((await s.search("blue", 5)).hits).toEqual([]);
    expect((await s.search("harbour", 5)).hits).toEqual([]);
  });

  test("what a step printed and what an agent thought are not searched", async () => {
    const s = words([session(folder(), "a", asked("Run it") + printed('lantern "type":"input" "agent_text"') + line({ type: "driver", event: { type: "agent_thought", text: "the lantern" } }))]);
    expect((await s.search("lantern", 5)).hits).toEqual([]);
  });

  test("a chat's other version is searched from the message on that was written anew: what it shares is found in the first one", async () => {
    const dir = folder();
    const both = asked("quince one");
    const s = words([session(dir, "first", both), session(dir, "second", both, { after: 1_000, updatedAt: 9 })]);
    expect((await s.search("quince", 10)).hits.map((h) => h.session)).toEqual(["first"]);
  });

  test("a side chat's words are its main session's, with no message of it to open", async () => {
    const dir = folder();
    const s = words([session(dir, "main", asked("lantern one")), session(dir, "side", asked("lantern two"), { under: "main", updatedAt: 4 })]);
    expect((await s.search("lantern", 5)).hits.map((h) => [h.session, h.seq, h.text])).toEqual([["main", undefined, "lantern two"]]);
  });

  test("a log that grew is read on, one that is another file is read anew, and a deleted session is found no more", async () => {
    const dir = folder();
    let all = [session(dir, "a", asked("first words"))];
    const s = words(() => [...all]);
    expect((await s.search("lantern", 5)).hits).toEqual([]);
    // Half a line is not read yet; whole, it is.
    const more = asked("a lantern at last");
    appendFileSync(all[0]!.path, more.slice(0, 40));
    expect((await s.search("lantern", 5)).hits).toEqual([]);
    appendFileSync(all[0]!.path, more.slice(40));
    expect((await s.search("lantern", 5)).hits).toHaveLength(1);
    writeFileSync(all[0]!.path, asked("only this"));
    expect((await s.search("lantern", 5)).hits).toEqual([]);
    expect((await s.search("only", 5)).hits).toHaveLength(1);
    all = [];
    expect((await s.search("only", 5)).hits).toEqual([]);
  });

  test("a record longer than any message is passed over, and what follows it is found", async () => {
    const s = words([session(folder(), "a", printed("x".repeat(5_000_000)) + asked("the lantern after it"))]);
    expect((await s.search("lantern", 5)).hits).toHaveLength(1);
  });

  test("a session whose log is gone, or whose lines can't be read, stops nothing", async () => {
    const dir = folder();
    const s = words([{ id: "gone", kind: "coding", path: join(dir, "gone.ndjson"), updatedAt: 9 }, session(dir, "a", `{"type":"input", broken\n${asked("a lantern")}`)]);
    expect((await s.search("lantern", 5)).hits.map((h) => h.session)).toEqual(["a"]);
  });

  test("with more words than are held, the least lately used sessions are left out and the answer says so", async () => {
    const dir = folder();
    const s = words([session(dir, "new", asked("lantern new"), { updatedAt: 2 }), session(dir, "old", asked("lantern old"), { updatedAt: 1 })], { heldMax: 5 });
    const got = await s.search("lantern", 5);
    expect(got.hits.map((h) => h.session)).toEqual(["new"]);
    expect(got.cut).toBe(true);
  });

  test("the row's text starts a little before the found word, on one line", () => {
    const long = `${"before ".repeat(30)}the lantern\n\nin the hall ${"after ".repeat(60)}`;
    const text = snippetOf(long, ["lantern"]);
    expect(text).toMatch(/^before (before )*the lantern in the hall after/);
    expect(text.indexOf("lantern")).toBeLessThan(80);
    expect(text.length).toBeLessThanOrEqual(200);
    expect(snippetOf("Lantern first", ["lantern"])).toBe("Lantern first");
    // Where the words stand together, not where the first of them does; and as a line reads, without its marks.
    expect(snippetOf(`${"The menu is still drawn the old way. ".repeat(6)}\n\n## Left\n- **Still open:** the \`cart\` page`, ["still", "open"])).toBe("drawn the old way. Left Still open: the cart page");
    expect(plainWords("ÉTÉ")).toBe("ete");
  });

  test("the row's text holds the found word however many letters the ones before it are counted as", () => {
    for (const [before, word] of [["안녕하세요 여러분 ", "등대"], ["Ａ㍿ ", "lantern"], ["がぎぐげご".normalize("NFD"), "灯台"], ["de\u0301ja\u0300 vu ", "phare"]] as const) {
      const text = snippetOf(`${before.repeat(60)}${word} ${"x ".repeat(20)}`, [plainWords(word)]);
      expect([word, text.includes(word)]).toEqual([word, true]);
      expect(text.indexOf(word)).toBeLessThan(100);
    }
    expect(snippetOf(`${"ｶﾞ".repeat(80)}灯台`, ["灯台"])).toBe("灯台");
  });

  test("the row's text shows the found word in Korean and Japanese too", () => {
    const korean = `${"오늘은 날씨가 좋아서 산책을 했습니다 ".repeat(20)}고양이를 보았습니다 ${"저녁을 먹었습니다 ".repeat(20)}`;
    expect(snippetOf(korean, wordsOf("고양이")).slice(0, 80)).toContain("고양이");
    const japanese = `${"天気がよかったので散歩しました。".repeat(20)}ねこがいました。${"ごはんを食べました。".repeat(20)}`;
    expect(snippetOf(japanese, wordsOf("ねこ")).slice(0, 80)).toContain("ねこ");
  });

  test("1,000 sessions, long ones among them: the engine's own work goes on while they are read and searched", async () => {
    const dir = folder();
    // 990 short ones, and 10 of 12 MB each: mostly what steps printed, with a message now and then.
    const step = printed("output ".repeat(9_000));
    const long = (n: number) => Array.from({ length: 190 }, (_, i) => step + asked(`message ${i} of the long session ${n}`)).join("");
    const all = Array.from({ length: 1_000 }, (_, n) => session(dir, `s${n}`, n % 100 === 50 ? long(n) : asked(`a short one, number ${n}`) + answered("Done."), { updatedAt: n }));
    const bytes = all.reduce((sum, s) => sum + statSync(s.path).size, 0);
    expect(bytes).toBeGreaterThan(100_000_000);
    const s = words(all, { waitMs: 20 });
    let last = performance.now();
    const gaps: number[] = [];
    const tick = setInterval(() => { const now = performance.now(); gaps.push(now - last); last = now; }, 1);
    const began = performance.now();
    let got = await s.search("message 189 long", 100);
    // An answer comes at once with what is read so far; the same question again finds the rest.
    expect(got.reading).toBe(true);
    while (got.reading) got = await s.search("message 189 long", 100);
    const took = performance.now() - began;
    clearInterval(tick);
    expect(got.hits.map((h) => h.session)).toEqual(all.filter((_, n) => n % 100 === 50).map((x) => x.id).reverse());
    const worst = Math.max(...gaps), late = gaps.filter((g) => g > 50).length;
    console.log(`said: ${(bytes / 1e6).toFixed(0)} MB in ${took.toFixed(0)} ms, ${gaps.length} ticks, longest gap ${worst.toFixed(1)} ms, over 50 ms: ${late}`);
    // Turns of the loop came all the while: a held loop would show one gap as long as the reading.
    expect(gaps.length).toBeGreaterThan(20);
    expect(worst).toBeLessThan(Math.max(250, took / 4));
  }, 60_000);
});
