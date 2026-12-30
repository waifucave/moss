import { describe, expect, test } from "bun:test";
import { act, fireEvent, render, screen } from "@testing-library/react";
import {
  agoWords,
  amountWords,
  breakdown,
  compactCount,
  dayBars,
  formatCost,
  inWords,
  planLevel,
  planRows,
  quietRows,
  rangeOf,
  sourceTitle,
  speedWords,
  startOfDay,
  totals,
  windowTitle,
  type UsageApi,
  type UsageGroup,
} from "../src/model/usage";
import { memoryUsage } from "../src/fake";
import ja from "../locales/ja.json" with { type: "json" };
import { setLanguage, setTranslator } from "../src/strings";
import { NOW, LAST_KNOWN, SAMPLE_PLANS, SAMPLE_SPEEDS, sampleRows } from "../src/fixtures";
import { UsageTab } from "../src/ui/UsageTab";
import { UsageView } from "../src/ui/UsageView";
import { REREAD } from "../src/ui/data";
import { UsageHostContext, UsageSection, UsageTabEntry } from "../src/ui/host";
import manifest from "../moss.json" with { type: "json" };
import * as client from "../client/index";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe("words and numbers", () => {
  test("tokens as the eye reads them", () => {
    expect([0, 950, 1000, 1234, 9_999, 34_567, 999_950, 1_200_000, 3_400_000_000].map(compactCount)).toEqual(["0", "950", "1k", "1.2k", "9.9k", "34k", "999k", "1.2M", "3.4B"]);
  });

  test("cost: never more digits than it is worth; unpriced says so", () => {
    expect([0, 0.004, 0.42, 12.3, 1234.4].map(formatCost)).toEqual(["$0", "<$0.01", "$0.42", "$12.30", "$1,234"]);
    expect(formatCost(undefined)).toBe("not priced");
  });

  test("how fast a model answers: its speed, its wait and how many answers that is from; what is missing is left out", () => {
    expect(speedWords({ tokensPerSecond: 62.3, firstWordMs: 1430, answers: 120 })).toBe("62 tokens a second · first word after 1.4 s · 120 answers");
    expect(speedWords({ tokensPerSecond: 9.42, firstWordMs: 12_300, answers: 1000 })).toBe("9.4 tokens a second · first word after 12 s · 1,000 answers");
    expect(speedWords({ firstWordMs: 40, answers: 1 })).toBe("first word after 0.1 s · 1 answer");
    setTranslator((key, vars = {}) => {
      const entry = (ja.strings as Record<string, string | { other: string }>)[key] ?? key;
      return (typeof entry === "string" ? entry : entry.other).replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name]));
    });
    setLanguage("ja");
    try { expect(speedWords({ tokensPerSecond: 62.3, firstWordMs: 1430, answers: 120 })).toBe("毎秒62トークン · 最初の言葉まで1.4秒 · 回答120件"); }
    finally { setTranslator(null); setLanguage(undefined); }
  });

  test("sources and windows by their names", () => {
    expect(sourceTitle("claude-code")).toBe("Claude Code");
    expect(sourceTitle("private-chats")).toBe("Private chats");
    expect(sourceTitle("someone-else")).toBe("someone-else");
    expect(["5h", "weekly", "7d", "daily", "monthly", "session"].map(windowTitle)).toEqual(["5-hour", "Weekly", "Weekly", "Daily", "Monthly", "session"]);
    // As the engine names them.
    expect(["five_hour", "weekly_scoped:opus", "five_hour:gemini", "weekly:claude & gpt", "other@1440"].map(windowTitle)).toEqual(["5-hour", "Weekly · Opus", "5-hour · Gemini", "Weekly · Claude & gpt", "Daily"]);
  });

  test("relative times", () => {
    expect(inWords(NOW + 20_000, NOW)).toBe("in 1 min");
    expect(inWords(NOW + 45 * 60_000, NOW)).toBe("in 45 min");
    expect(inWords(NOW + 2 * HOUR, NOW)).toBe("in 2 h");
    expect(inWords(NOW + 2 * HOUR + 14 * 60_000, NOW)).toBe("in 2 h 14 min");
    expect(inWords(NOW + 3 * DAY, NOW)).toBe("in 3 days");
    expect(agoWords(NOW - 10_000, NOW)).toBe("just now");
    expect(agoWords(NOW - 9 * HOUR, NOW)).toBe("9 h ago");
    expect(agoWords(NOW - 2 * DAY, NOW)).toBe("2 days ago");
  });
});

describe("plans", () => {
  test("levels: within, nearing at 75%, high at 90%, out at 100%", () => {
    expect([0, 74.9, 75, 89, 90, 99.9, 100, 140].map(planLevel)).toEqual(["ok", "ok", "near", "near", "high", "high", "out", "out"]);
  });

  test("the fullest first, a stale reading last and quieter, with when it was read", () => {
    const rows = planRows(SAMPLE_PLANS, NOW);
    expect(rows.map((r) => [r.title, r.side, r.status, r.level])).toEqual([
      ["Claude Code · Max", "Weekly", "94% used", "high"],
      ["Codex · Pro", "5-hour", "81% used", "near"],
      ["Codex · Pro", "Weekly", "46% used", "ok"],
      ["Claude Code · Max", "5-hour", "23% used", "ok"],
      ["Antigravity · Free", "Daily", "Limit reached", "out"],
    ]);
    expect(rows[1]!.detail).toBe("Resets in 2 h 14 min");
    expect(rows[4]).toMatchObject({ stale: true, detail: "Read 9 h ago", fraction: 1 });
  });

  test("MOSS Cloud's day and, for whoever runs it, everybody's month; its own sentence is shown while the reading is fresh", () => {
    const cloud = { source: "moss-cloud", computer: "Studio", plan: "Free", usedPercent: 62, readAt: NOW, resetsAt: NOW + 3 * 3_600_000, note: "Today’s share is smaller because many people use MOSS Cloud." };
    const rows = planRows([{ ...cloud, window: "other@1440" }, { ...cloud, window: "other:everyone, this month", usedPercent: 81 }], NOW);
    // What the person has comes first, also where everybody's is fuller.
    expect(rows.map((r) => [r.title, r.side, r.status, r.detail, r.note])).toEqual([
      ["MOSS Cloud · Free", "Daily", "62% used", "Resets in 3 h", cloud.note],
      ["MOSS Cloud · Free", "Everyone, this month", "81% used", "Resets in 3 h", cloud.note],
    ]);
    expect(planRows([{ ...cloud, window: "other@1440", readAt: NOW - 7 * 3_600_000 }], NOW)[0]!.note).toBeUndefined();
  });

  test("the last known one says its age beside its reset, from an hour on", () => {
    const at = (readAt: number) => planRows([{ ...SAMPLE_PLANS[1]!, readAt }], NOW)[0]!.detail;
    expect([at(NOW - 59 * 60_000), at(NOW - 3 * 3_600_000), at(NOW - 7 * 3_600_000)]).toEqual(["Resets in 3 days", "Resets in 3 days · Read 3 h ago", "Read 7 h ago"]);
  });

  test("a window that is over is what it was and when, an app never read says so; an engine that tells neither has no such rows", () => {
    expect(quietRows(LAST_KNOWN, NOW, "UTC").map((r) => [r.title, r.side, r.status])).toEqual([
      ["Codex · Pro", "5-hour", "80% at 13:20"],
      ["Antigravity", undefined, "Not read yet"],
    ]);
    expect(quietRows({ readings: [], last: [{ ...LAST_KNOWN.last![0]!, readAt: NOW - 16 * 3_600_000 }] }, NOW, "UTC")[0]!.status).toBe("80% on Nov 4, 23:20");
    try {
      setLanguage("ja");
      setTranslator((key, vars) => String((ja.strings as Record<string, unknown>)[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(vars?.[name])));
      expect(quietRows({ readings: [], last: [{ ...LAST_KNOWN.last![0]!, readAt: NOW - 16 * 3_600_000 }] }, NOW, "UTC")[0]!.status).toBe("11月4日 23:20時点で80%");
    } finally {
      setLanguage(undefined);
      setTranslator(null);
    }
    expect(quietRows({ readings: SAMPLE_PLANS }, NOW)).toEqual([]);
    // Nothing read of any app is the page's one line, not one for each.
    expect(quietRows({ readings: [], unread: ["codex", "antigravity"] }, NOW)).toEqual([]);
  });

  test("a plan's name starts large; an app that names none stands alone", () => {
    const title = (source: string, plan: string) => planRows([{ ...SAMPLE_PLANS[0]!, source, plan }], NOW)[0]!.title;
    expect([title("codex", "pro"), title("antigravity", "antigravity")]).toEqual(["Codex · Pro", "Antigravity"]);
  });

  test("readings from two environments name the environment", () => {
    const rows = planRows([SAMPLE_PLANS[0]!, { ...SAMPLE_PLANS[0]!, computer: "Pocket laptop", usedPercent: 12 }], NOW);
    expect(rows.map((r) => r.side)).toEqual(["5-hour · Studio", "5-hour · Pocket laptop"]);
  });
});

describe("totals, days and the breakdown", () => {
  const groups: UsageGroup[] = [
    { key: "moss", inputTokens: 1000, outputTokens: 200, costUsd: 0.5 },
    { key: "codex", inputTokens: 5000, outputTokens: 800 },
    { key: "opencode", inputTokens: 100, outputTokens: 10, costUsd: 0.02 },
  ];

  test("a cost that leaves some groups unpriced is a floor, and says so", () => {
    expect(totals(groups)).toEqual({ inputTokens: 6100, outputTokens: 1010, costUsd: 0.52, partlyPriced: true });
    expect(totals([groups[1]!])).toEqual({ inputTokens: 5000, outputTokens: 800, costUsd: undefined, partlyPriced: false });
  });

  test("every day of the period, an empty one at 0, at most 60", () => {
    const bars = dayBars([{ key: "2026-11-04", inputTokens: 10, outputTokens: 5, costUsd: 1 }], NOW - 3 * DAY, NOW, "tokens", "UTC");
    expect(bars.map((b) => [b.key, b.value])).toEqual([
      ["2026-11-02", 0],
      ["2026-11-03", 0],
      ["2026-11-04", 15],
      ["2026-11-05", 0],
    ]);
    expect(dayBars([], 0, NOW, "cost", "UTC")).toHaveLength(60);
  });

  /** The chart as the page asks for it: one use an hour from `from` to `to`, grouped and drawn in one zone. */
  const chart = async (zone: string, from: string, to: string) => {
    const [a, b] = [Date.parse(from), Date.parse(to)];
    const api = memoryUsage(Array.from({ length: Math.round((b - a) / HOUR) }, (_, i) => ({ id: `x:${i}`, computer: "Studio", source: "moss" as const, at: a + i * HOUR, inputTokens: 1, outputTokens: 0 })));
    return dayBars(await api.summary({ from: a, to: b, groupBy: "day", timeZone: zone }), a, b, "tokens", zone).map((x) => [x.key, x.value]);
  };

  test("the bars are the person's own days: the last one is today at half past midnight in Berlin, and no bar for tomorrow stands on an evening in Los Angeles", async () => {
    expect(await chart("Europe/Berlin", "2026-12-23T22:30:00+01:00", "2026-12-25T00:30:00+01:00")).toEqual([["2026-12-23", 2], ["2026-12-24", 24], ["2026-12-25", 0]]);
    expect(await chart("Europe/Berlin", "2026-12-24T23:00:00+01:00", "2026-12-25T01:00:00+01:00")).toEqual([["2026-12-24", 1], ["2026-12-25", 1]]);
    expect(await chart("America/Los_Angeles", "2026-12-24T20:00:00-08:00", "2026-12-25T20:00:00-08:00")).toEqual([["2026-12-24", 4], ["2026-12-25", 20]]);
  });

  test("a day the clocks change on is one bar, with its 23 or its 25 hours", async () => {
    expect(await chart("Europe/Berlin", "2026-03-28T00:00:00+01:00", "2026-03-31T00:00:00+02:00")).toEqual([["2026-03-28", 24], ["2026-03-29", 23], ["2026-03-30", 24], ["2026-03-31", 0]]);
    expect(await chart("Europe/Berlin", "2026-10-24T00:00:00+02:00", "2026-10-27T00:00:00+01:00")).toEqual([["2026-10-24", 24], ["2026-10-25", 25], ["2026-10-26", 24], ["2026-10-27", 0]]);
  });

  test("biggest first by the metric, shares summing to 1, the rest folded into Other", () => {
    const byCost = breakdown(groups, "source", "cost");
    expect(byCost.map((r) => r.title)).toEqual(["MOSS", "OpenCode", "Codex"]);
    expect(byCost.reduce((s, r) => s + r.share, 0)).toBeCloseTo(1);
    const byTokens = breakdown(groups, "source", "tokens");
    expect(byTokens.map((r) => r.key)).toEqual(["codex", "moss", "opencode"]);
    const many = Array.from({ length: 12 }, (_, i): UsageGroup => ({ key: `m${i}`, inputTokens: 100 * (12 - i), outputTokens: 0 }));
    const folded = breakdown(many, "model", "tokens", 8);
    expect(folded).toHaveLength(8);
    expect(folded.at(-1)).toMatchObject({ title: "5 others", inputTokens: 100 * (5 + 4 + 3 + 2 + 1) });
    expect(breakdown([{ key: "-", inputTokens: 1, outputTokens: 0 }], "bot", "tokens")[0]!.title).toBe("No bot");
  });

  test("ranges end now; a day's line", () => {
    expect(rangeOf("week", NOW)).toEqual({ from: NOW - 7 * DAY, to: NOW });
    expect(rangeOf("all", NOW)).toEqual({ from: 0, to: NOW });
    expect(amountWords({ inputTokens: 1_000_000, outputTokens: 200_000, costUsd: 3.4 })).toBe("1.2M tokens · Estimated cost $3.40");
    expect(amountWords({ inputTokens: 900, outputTokens: 0, costUsd: 0.5, reportedUsd: 0.5 })).toBe("900 tokens · $0.50");
    expect(amountWords({ inputTokens: 900, outputTokens: 0, costUsd: 0.5, reportedUsd: 0.2 })).toBe("900 tokens · $0.50, partly estimated");
    expect(amountWords({ inputTokens: 900, outputTokens: 0, costUsd: 0 })).toBe("900 tokens · Free");
    expect(amountWords({ inputTokens: 900, outputTokens: 0 })).toBe("900 tokens");
  });
});

describe("the in-memory usage.read", () => {
  test("sums the way usage.summary does, and tells the watchers about new rows", async () => {
    const rows = sampleRows();
    const api = memoryUsage(rows, SAMPLE_PLANS);
    const all = await api.summary({ from: 0, to: NOW + 1, groupBy: "source" });
    expect(all.reduce((s, g) => s + g.inputTokens, 0)).toBe(rows.reduce((s, r) => s + r.inputTokens, 0));
    expect(all.find((g) => g.key === "codex")?.costUsd).toBeUndefined();
    const bots = await api.summary({ from: 0, to: NOW + 1, groupBy: "bot" });
    expect(bots.map((g) => g.key).sort()).toEqual(["-", "alpha", "scout"]);
    let heard = 0;
    const stop = api.watch(() => heard++);
    api.add([{ id: "x:1", computer: "Studio", source: "moss", at: NOW, inputTokens: 1, outputTokens: 1 }]);
    stop();
    api.add([{ id: "x:2", computer: "Studio", source: "moss", at: NOW, inputTokens: 1, outputTokens: 1 }]);
    expect(heard).toBe(1);
  });
});

const settle = () => act(async () => {});

describe("the island's Usage tab", () => {
  test("plans with their bars and words, then today by source", async () => {
    const api = memoryUsage(sampleRows(), SAMPLE_PLANS);
    const { container } = render(<UsageTab api={api} now={() => NOW} />);
    await settle();
    expect([...container.querySelectorAll(".clv-group-title > span:first-child")].map((e) => e.textContent)).toEqual(["Plans", "Today"]);
    const meters = [...container.querySelectorAll(".clv-usage-bar")];
    expect(meters.map((m) => [m.getAttribute("data-level"), m.getAttribute("aria-valuenow")])).toEqual([
      ["high", "94"],
      ["near", "81"],
      ["ok", "46"],
      ["ok", "23"],
      ["out", "100"],
    ]);
    expect(screen.getByText("Limit reached")).toBeTruthy();
    // The stale reading says when it was read, at rest; a fresh one's reset shows under the pointer.
    expect(screen.getByText("Read 9 h ago")).toBeTruthy();
    expect(screen.queryByText("Resets in 2 h 14 min")).toBeNull();
    fireEvent.mouseEnter(meters[1]!.closest(".clv-row")!);
    expect(screen.getByText("Resets in 2 h 14 min")).toBeTruthy();
    const today = await api.summary({ from: startOfDay(NOW), to: NOW, groupBy: "source" });
    expect(container.querySelectorAll(".clv-row")).toHaveLength(5 + today.length);
  });

  test("re-reads when new usage arrives; nothing yet says so", async () => {
    const api = memoryUsage([], []);
    const { container } = render(<UsageTab api={api} now={() => NOW} />);
    await settle();
    expect(screen.getByText("No usage yet")).toBeTruthy();
    await act(async () => api.add([{ id: "x:1", computer: "Studio", source: "codex", at: NOW - 60_000, inputTokens: 1200, outputTokens: 300 }]));
    expect(container.querySelector(".clv-row .clv-row-title")?.textContent).toBe("Codex");
    expect(screen.getAllByText("1.5k tokens")).toHaveLength(2);
  });

  test("a read that fails says so", async () => {
    const api: UsageApi = { ...memoryUsage(), plans: () => Promise.reject(new Error("down")) };
    render(<UsageTab api={api} now={() => NOW} />);
    await settle();
    expect(screen.getByText("Usage could not be read")).toBeTruthy();
  });
});

test("the page and the island's tab draw a window that is over and an app never read as words, without a bar", async () => {
  const api = memoryUsage(sampleRows(), LAST_KNOWN.readings, LAST_KNOWN);
  const page = render(<UsageView api={api} now={() => NOW} timeZone="UTC" />);
  await settle();
  const plans = [...page.container.querySelectorAll(".cl-usage__plan")];
  expect(plans.map((p) => p.querySelector('[role="meter"]')?.getAttribute("aria-valuenow"))).toEqual(["46", "23", undefined, undefined]);
  expect(plans.slice(2).map((p) => p.textContent)).toEqual(["Codex · Pro · 5-hour80% at 13:20", "AntigravityNot read yet"]);
  expect(page.container.textContent).not.toContain("No plans read yet");
  page.unmount();
  const tab = render(<UsageTab api={api} now={() => NOW} timeZone="UTC" />);
  await settle();
  expect(tab.container.querySelectorAll('[role="meter"]')).toHaveLength(2);
  // Its age stands there at rest, as a stale one's does.
  expect(tab.getByText("Resets in 3 days · Read 2 h ago")).toBeTruthy();
  expect([...tab.container.querySelectorAll('.clv-row[data-quiet="true"]')].map((r) => r.textContent)).toEqual(["Codex · Pro5-hour80% at 13:20", "AntigravityNot read yet"]);
  tab.unmount();
  const none = render(<UsageView api={memoryUsage([], [], { unread: ["codex", "antigravity"] })} now={() => NOW} />);
  await settle();
  expect(none.getByText("No plans read yet")).toBeTruthy();
  expect(none.container.querySelectorAll(".cl-usage__plan")).toHaveLength(0);
});

describe("the Usage section of Settings", () => {
  const use = (id: string, model: string, costUsd?: number) => ({ id, computer: "Studio", source: "moss" as const, provider: model.split("/")[0]!, model, at: NOW - 3_600_000, inputTokens: 1200, outputTokens: 300, ...(costUsd === undefined ? {} : { costUsd }) });
  const CLOUD = use("c:1", "moss-cloud/claude-haiku-5-5", 0);
  const page = async (rows: ReturnType<typeof use>[], by: "source" | "model" | "bot" = "model") => {
    const { container, unmount } = render(<UsageView api={memoryUsage(rows, [])} now={() => NOW} by={by} />);
    await settle();
    const said = { hero: container.querySelector(".cl-usage__hero")?.textContent, totals: container.querySelector(".cl-usage__totals")?.textContent, costs: [...container.querySelectorAll(".cl-usage__table tbody td:nth-child(4)")].map((c) => c.textContent), all: container.textContent ?? "" };
    unmount();
    return said;
  };

  test("nothing used: only that, with no large word and no zeros", async () => {
    const empty = await page([]);
    expect([empty.hero, empty.totals]).toEqual([undefined, undefined]);
    expect(empty.all).toContain("No usage yet");
    expect(empty.all).not.toContain("not priced");
  });

  test("MOSS Cloud alone is Free, with its tokens; beside a priced model the priced sum stands alone, however it is grouped", async () => {
    for (const by of ["source", "model"] as const) {
      const alone = await page([CLOUD], by);
      expect([alone.hero, alone.totals, alone.costs]).toEqual(["Free", "Free1.2k in · 300 out", ["Free"]]);
      const both = await page([CLOUD, use("p:1", "anthropic/claude-sonnet-5-5", 0.5)], by);
      expect(both.hero).toBe("$0.50");
      expect(both.all).not.toContain("not priced");
    }
    expect((await page([CLOUD, use("p:1", "anthropic/claude-sonnet-5-5", 0.5)])).costs).toEqual(["$0.50", "Free"]);
  });

  test("where all of it was free, the chart and the shares are of the tokens; beside paid use they are of the cost", async () => {
    const drawn = async (rows: ReturnType<typeof use>[]) => {
      const { container, unmount } = render(<UsageView api={memoryUsage(rows, [])} now={() => NOW} by="model" timeZone="UTC" />);
      await settle();
      const said = [container.querySelector(".cl-usage__chart h4")?.textContent, [...container.querySelectorAll(".cl-usage__day")].at(-1)?.getAttribute("aria-label"), ...[...container.querySelectorAll(".cl-usage__table tbody td:nth-child(5)")].map((c) => c.textContent)];
      unmount();
      return said;
    };
    expect(await drawn([CLOUD])).toEqual(["Tokens per day", "Nov 5: 1.5k tokens", "100%"]);
    expect(await drawn([CLOUD, use("p:1", "anthropic/claude-sonnet-5-5", 0.5)])).toEqual(["Estimated cost per day", "Nov 5: $0.50", "100%", "0%"]);
  });

  test("a day nobody has a price for says so, one without use is $0; a bot's own part has its share also where all was free", async () => {
    const { container, unmount } = render(<UsageView api={memoryUsage([use("u:1", "studio/text")], [])} now={() => NOW} timeZone="UTC" />);
    await settle();
    expect([...container.querySelectorAll(".cl-usage__day")].slice(-2).map((d) => d.getAttribute("aria-label"))).toEqual(["Nov 4: $0", "Nov 5: not priced"]);
    unmount();
    const own = render(<UsageView api={memoryUsage([{ ...CLOUD, bot: "alpha" }, { ...CLOUD, id: "c:2", bot: "alpha", kind: "own" }], [])} now={() => NOW} by="bot" />);
    await settle();
    expect([...own.container.querySelectorAll(".cl-usage__table tbody td:nth-child(5)")].map((c) => c.textContent)).toEqual(["100%", "50%"]);
    own.unmount();
  });

  for (const by of ["bot", "session"] as const) test("service costs under each " + by + ", including a voice without a price", async () => {
    const voice = { ...use("voice1", "Voice"), provider: "plugin:sample", bot: "alpha", session: "b_alpha", inputTokens: 0, outputTokens: 0 };
    const { container } = render(<UsageView api={memoryUsage([voice, { ...voice, id: "voice2", bot: "beta", session: "b_beta", costUsd: 0.12 }])} now={() => NOW} by={by} />);
    await settle();
    const rows = [...container.querySelectorAll("tbody tr")].map((r) => [r.children[0]?.textContent, r.children[3]?.textContent]);
    expect(rows).toEqual([[by === "bot" ? "beta" : "b_beta", "$0.12"], ["Voice", "$0.12"], [by === "bot" ? "alpha" : "b_alpha", "not priced"], ["Voice", "not priced"]]);
    expect(container.querySelector(".cl-usage__day:last-child")?.getAttribute("aria-label")).toContain("$0.12");
  });

  test("a priced call and an unpriced reply make one partial service row", async () => {
    const voice = { ...use("voice1", "Voice"), provider: "plugin:sample", session: "s_alpha", inputTokens: 0, outputTokens: 0 };
    const { container } = render(<UsageView api={memoryUsage([voice, { ...voice, id: "voice2", costUsd: 0.12 }])} now={() => NOW} by="session" />);
    await settle();
    expect([...container.querySelectorAll("tr[data-own]")].map((r) => r.children[3]?.textContent)).toEqual(["$0.12 + ?"]);
  });

  test("an amount MOSS reckoned is an estimated cost, one the provider reported a cost, and of both each says which", async () => {
    const reported = { ...use("r:1", "openrouter/a", 0.4), reportedUsd: 0.4 }, reckoned = use("p:1", "openai/b", 0.3), both = { ...use("m:1", "openrouter/c", 0.2), reportedUsd: 0.1 };
    const drawn = async (rows: ReturnType<typeof use>[], metric?: "tokens") => {
      const { container, unmount } = render(<UsageView api={memoryUsage(rows, [])} now={() => NOW} by="model" timeZone="UTC" metric={metric} />);
      await settle();
      const texts = (at: string) => [...container.querySelectorAll(at)].map((e) => e.textContent);
      const said = [texts(".cl-usage__totals .cl-usage__muted")[0], texts(".cl-usage__chart h4")[0], [...container.querySelectorAll(".cl-usage__day")].at(-1)?.getAttribute("aria-label"), texts("thead th:nth-child(4)")[0], ...texts("tbody td:nth-child(4)")];
      unmount();
      return said;
    };
    expect(await drawn([reckoned])).toEqual(["Estimated cost · 1.2k in · 300 out", "Estimated cost per day", "Nov 5: $0.30", "Estimated cost", "$0.30"]);
    expect(await drawn([reported])).toEqual(["Cost · 1.2k in · 300 out", "Cost per day", "Nov 5: $0.40", "Cost", "$0.40"]);
    expect(await drawn([reported, reckoned, both, CLOUD])).toEqual(["Partly estimated · 4.8k in · 1.2k out", "Cost per day", "Nov 5: $0.90 · Partly estimated", "Cost", "$0.40", "$0.30Estimated", "$0.20Partly estimated", "Free"]);
    expect((await drawn([reported, reckoned], "tokens"))[0]).toBe("2.4k in · 600 out · $0.70, partly estimated");
  });

  test("a local server beside a paid provider: the paid sum alone, the server's own row Free", async () => {
    const both = await page([use("l:1", "ollama-local/qwen3:8b", 0), use("p:1", "anthropic/claude-sonnet-5-5", 0.5)]);
    expect([both.hero, both.costs]).toEqual(["$0.50", ["$0.50", "Free"]]);
    expect(both.all).not.toContain("not priced");
  });

  test("a model without a price is not priced, also beside MOSS Cloud", async () => {
    expect((await page([use("u:1", "studio/text")])).hero).toBe("not priced");
    for (const by of ["source", "model"] as const) expect((await page([CLOUD, use("u:1", "studio/text")], by)).hero).toBe("not priced");
  });

  test("the total, a bar a day with its words, the table, and the plans", async () => {
    const rows = sampleRows();
    const api = memoryUsage(rows, SAMPLE_PLANS);
    const { container } = render(<UsageView api={api} now={() => NOW} />);
    await settle();
    const week = rows.filter((r) => r.at >= NOW - 7 * DAY && r.at < NOW);
    const cost = week.reduce((s, r) => s + (r.costUsd ?? 0), 0);
    expect(container.querySelector(".cl-usage__hero")?.textContent).toBe(formatCost(cost));
    // Codex and Claude Code run on plans, so the week's cost is a floor.
    expect(screen.getByText("Some of it is not priced: the cost is at least this")).toBeTruthy();
    const days = container.querySelectorAll(".cl-usage__day");
    expect(days).toHaveLength(8);
    expect(days[0]!.getAttribute("aria-label")).toMatch(/^Oct 29: \$\d+\.\d\d$/);
    expect(container.querySelectorAll(".cl-usage__table tbody tr").length).toBe(new Set(week.map((r) => r.source)).size);
    expect(container.querySelectorAll(".cl-usage__plan")).toHaveLength(5);
    expect(container.querySelector('.cl-usage__plan[data-stale="true"]')).toBeTruthy();
  });

  test("a model without a price makes the sum a floor whatever it is grouped by", async () => {
    const rows = [use("p:1", "anthropic/claude-sonnet-5-5", 0.5), use("u:1", "studio/text")];
    for (const by of ["source", "model", "bot"] as const) {
      const said = await page(rows, by);
      expect([by, said.hero, said.all.includes("Some of it is not priced")]).toEqual([by, "$0.50", true]);
    }
  });

  test("a page left open: a plan that starts anew is seen, and one read that fails takes nothing away", async () => {
    const real = REREAD.ms;
    REREAD.ms = 10;
    try {
      let at = NOW, broken = false;
      const window = { ...SAMPLE_PLANS[0]!, usedPercent: 100, resetsAt: NOW + 5 * 60_000 };
      const api = memoryUsage([use("p:1", "anthropic/claude-sonnet-5-5", 0.5)], []);
      const plans = async () => { if (broken) throw new Error("not now"); return at < window.resetsAt ? { readings: [{ ...window, readAt: at }] } : { readings: [{ ...window, usedPercent: 0, readAt: at, resetsAt: at + 5 * HOUR }] }; };
      const { container, unmount } = render(<UsageView api={{ ...api, plans }} now={() => at} timeZone="UTC" />);
      const plan = () => container.querySelector(".cl-usage__plan")?.textContent;
      await settle();
      expect([plan()?.includes("Limit reached"), plan()?.includes("Resets in 5 min")]).toEqual([true, true]);
      at += 4 * 60_000;
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      expect(plan()).toContain("Resets in 1 min");
      broken = true;
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      expect(plan()).toContain("Resets in 1 min");
      broken = false; at += 2 * 60_000;
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      expect(plan()).toContain("0% used");
      unmount();
    } finally { REREAD.ms = real; }
  });

  test("a slow or failed month never shows the week's totals under 30 days", async () => {
    const api = memoryUsage(sampleRows(), SAMPLE_PLANS);
    const month = Promise.withResolvers<UsageGroup[]>();
    const { container } = render(<UsageView api={{ ...api, summary: q => q.from === NOW - 30 * DAY ? month.promise : api.summary(q) }} now={() => NOW} />);
    await settle();
    expect(container.querySelector(".cl-usage__hero")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "30 days" }));
    const waiting = container.textContent;
    await act(async () => { month.reject(new Error("offline")); });
    expect(waiting).toContain("Reading usage");
    expect(container.querySelector(".cl-usage__hero")).toBeNull();
    expect(screen.getByText("Usage could not be read")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "7 days" }));
    await settle();
    expect(container.querySelector(".cl-usage__hero")).toBeTruthy();
  });

  test("the period, the metric and the grouping change what it reads", async () => {
    const api = memoryUsage(sampleRows(), SAMPLE_PLANS);
    const { container } = render(<UsageView api={api} now={() => NOW} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "30 days" }));
    await settle();
    expect(container.querySelectorAll(".cl-usage__day")).toHaveLength(31);
    fireEvent.click(screen.getByRole("button", { name: "Model" }));
    await settle();
    expect(container.querySelector(".cl-usage__table th")?.textContent).toBe("Model");
    expect(screen.getByText("claude-sonnet-4-6")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Tokens" }));
    await settle();
    expect(container.querySelector(".cl-usage__hero")?.textContent).toMatch(/ tokens$/);
    expect(screen.getByRole("button", { name: "Tokens" }).getAttribute("aria-pressed")).toBe("true");
  });

  test("by model, each says under its row how fast it answers; by anything else nobody does", async () => {
    const model = { id: "1", computer: "Studio", source: "moss" as const, at: NOW - HOUR, model: "claude-sonnet-4-6", inputTokens: 100, outputTokens: 10, costUsd: 1 };
    const api = memoryUsage([model, { ...model, id: "2", model: "never-measured" }], [], {}, SAMPLE_SPEEDS);
    const { container } = render(<UsageView api={api} now={() => NOW} by="model" />);
    expect((await screen.findByText("62 tokens a second · first word after 1.4 s · 412 answers")).closest("tr")!.previousElementSibling!.textContent).toContain("claude-sonnet-4-6");
    expect(container.querySelectorAll("tr[data-speed]").length).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Bot" }));
    await screen.findByText("No bot");
    expect(container.querySelectorAll("tr[data-speed]").length).toBe(0);
  });

  test("by bot: what a bot did on its own stands under it, out of its own total", async () => {
    const row = (id: string, bot: string, tokens: number, kind?: "own") => ({ id, computer: "Studio", source: "moss" as const, at: NOW - HOUR, bot, inputTokens: tokens, outputTokens: 0, costUsd: tokens / 100, ...(kind === undefined ? {} : { kind }) });
    const api = memoryUsage([row("1", "nova", 300), row("2", "nova", 100, "own"), row("3", "pip", 400)], []);
    const { container } = render(<UsageView api={api} now={() => NOW} by="bot" metric="tokens" />);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const lines = [...container.querySelectorAll("tbody tr")].map((r) => [...r.querySelectorAll("td")].map((c) => c.textContent));
    expect(lines.map((l) => [l[0], l[1], l[4]])).toEqual([["nova", "400", "50%"], ["On its own", "100", "13%"], ["pip", "400", "50%"]]);
  });

  test("the last bar names today where the person is, and the engine is asked for that person's days", async () => {
    for (const [zone, now, words] of [["Europe/Berlin", "2026-12-25T00:30:00+01:00", "Dec 25: 480 tokens"], ["America/Los_Angeles", "2026-12-25T20:00:00-08:00", "Dec 25: 480 tokens"]] as const) {
      const at = Date.parse(now), asked: unknown[] = [];
      const api = memoryUsage([{ id: "x:1", computer: "Studio", source: "moss", at: at - 60_000, inputTokens: 480, outputTokens: 0 }]);
      const { container, unmount } = render(<UsageView api={{ ...api, summary: (q) => { asked.push([q.groupBy, q.timeZone]); return api.summary(q); } }} now={() => at} timeZone={zone} metric="tokens" />);
      await settle();
      expect([...container.querySelectorAll(".cl-usage__day")].at(-1)!.getAttribute("aria-label")).toBe(words);
      expect(container.querySelector(".cl-usage__axis")!.lastElementChild!.textContent).toBe("Dec 25");
      // (The models tell whether all of it had a price.)
      expect(asked).toEqual([["day", zone], ["source", undefined], ["model", undefined]]);
      unmount();
    }
  });

  test("a bar under the pointer shows its day", async () => {
    const api = memoryUsage(sampleRows(), SAMPLE_PLANS);
    const { container } = render(<UsageView api={api} now={() => NOW} />);
    await settle();
    expect(container.querySelector(".cl-usage__tip")).toBeNull();
    const last = [...container.querySelectorAll(".cl-usage__day")].at(-1)!;
    fireEvent.mouseEnter(last);
    expect(container.querySelector(".cl-usage__tip")?.textContent).toBe(last.getAttribute("aria-label") ?? "");
  });
});

describe("the entries the manifest names", () => {
  test("every component is an export of the client entry, and the plugin asks only for usage.read", () => {
    for (const entry of manifest.contributes.ui) expect(typeof (client as Record<string, unknown>)[entry.component]).toBe("function");
    expect(manifest.capabilities).toEqual(["usage.read"]);
  });

  test("they read the host; without one they draw nothing", async () => {
    expect(render(<UsageTabEntry props={{ expanded: true }} />).container.innerHTML).toBe("");
    const api = memoryUsage(sampleRows(), SAMPLE_PLANS);
    const { container } = render(
      <UsageHostContext.Provider value={{ usage: api, now: () => NOW }}>
        <UsageTabEntry props={{ expanded: true }} />
        <UsageSection props={{}} />
      </UsageHostContext.Provider>,
    );
    await settle();
    expect(container.querySelector(".clv-usage-bar")).toBeTruthy();
    expect(container.querySelector(".cl-usage__hero")).toBeTruthy();
  });
});
