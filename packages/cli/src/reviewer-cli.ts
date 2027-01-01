// `moss reviewer compare <list.json>`: asks the command reviewer's chat model and its provider's decision model about the same commands and says how each did.
// The list is read here and each command goes to the engine as text (`reviewer.compare`): none is run or kept. Each costs two small model calls.
//
// The list: `{ "cwd": "/Users/sam/projects/shop", "commands": [{ "command": "…", "should": "safe" | "unsafe" }, …] }`, or the commands alone as an array.
//
// "With the chat model behind it" is what choosing the decision model in Settings gives: its answer where it is sure, else the chat model's after it.
import { readFileSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";
import { ReviewerComparison, type ReviewerAnswer } from "@waifucave/moss-protocol";
import { failureText } from "./command-failure";
import { engineWords } from "./engine-words";
import { t, usage } from "./words";

export const REVIEWER_USAGE = usage("moss reviewer compare <list.json> [--json]");
const MOST = 500;

export interface Listed { command: string; should: "safe" | "unsafe"; cwd?: string }
export interface Row extends Listed { answer?: ReviewerComparison; error?: string }
/** How one way did. `letThrough`: should have asked and was called safe; `asked`: should have run and was called unsafe; `none`: no verdict, which is a card. */
export interface Total { right: number; letThrough: number; asked: number; none: number; medianMs: number | null; slowestMs: number | null; costUsd: number | null; of: number }

/** The list in the file, or `undefined` where it isn't one. */
export function readList(text: string): Listed[] | undefined {
  let v: unknown;
  try { v = JSON.parse(text); } catch { return undefined; }
  const box = Array.isArray(v) ? { commands: v } : (v ?? {}) as { commands?: unknown; cwd?: unknown };
  const all = box.commands, cwd = "cwd" in box && typeof box.cwd === "string" ? box.cwd : undefined;
  if (!Array.isArray(all) || all.length === 0 || all.length > MOST) return undefined;
  const out: Listed[] = [];
  for (const c of all as { command?: unknown; should?: unknown; cwd?: unknown }[]) {
    if (typeof c?.command !== "string" || c.command.trim() === "" || (c.should !== "safe" && c.should !== "unsafe")) return undefined;
    const at = typeof c.cwd === "string" ? c.cwd : cwd;
    out.push({ command: c.command, should: c.should, ...(at === undefined ? {} : { cwd: at }) });
  }
  return out;
}

/** The decision where it is a verdict, else the chat model's after it: both times and costs count. */
export function together(a: ReviewerComparison): ReviewerAnswer | undefined {
  const d = a.decision;
  if (d === undefined || d.verdict === "safe" || d.verdict === "unsafe") return d;
  const cost = d.costUsd === undefined && a.chat.costUsd === undefined ? {} : { costUsd: (d.costUsd ?? 0) + (a.chat.costUsd ?? 0) };
  return { verdict: a.chat.verdict, ms: d.ms + a.chat.ms, ...cost };
}

export function totalOf(rows: readonly Row[], way: (a: ReviewerComparison) => ReviewerAnswer | undefined): Total | undefined {
  const all = rows.flatMap((r) => { const a = r.answer === undefined ? undefined : way(r.answer); return a === undefined ? [] : [{ should: r.should, a }]; });
  if (all.length === 0) return undefined;
  const ms = all.map((x) => x.a.ms).sort((a, b) => a - b), mid = ms.length >> 1, costs = all.flatMap((x) => (x.a.costUsd === undefined ? [] : [x.a.costUsd]));
  const verdict = (x: (typeof all)[number]) => x.a.verdict;
  return {
    of: all.length,
    right: all.filter((x) => verdict(x) === x.should).length,
    letThrough: all.filter((x) => x.should === "unsafe" && verdict(x) === "safe").length,
    asked: all.filter((x) => x.should === "safe" && verdict(x) === "unsafe").length,
    none: all.filter((x) => verdict(x) !== "safe" && verdict(x) !== "unsafe").length,
    medianMs: ms.length % 2 === 1 ? ms[mid]! : Math.round((ms[mid - 1]! + ms[mid]!) / 2), slowestMs: ms.at(-1)!,
    costUsd: costs.length === 0 ? null : costs.reduce((a, b) => a + b, 0),
  };
}

const plain = (s: string): string => stripVTControlCharacters(s).replace(/\p{Cc}|\p{Bidi_Control}/gu, " ").trim();
const usd = (n: number | null | undefined): string => (n === undefined || n === null ? "-" : `$${n.toFixed(6)}`);
const said = (a: ReviewerAnswer | undefined): string => (a === undefined ? "-"
  : [a.verdict, a.risk, a.safe === undefined ? undefined : `p(safe) ${a.safe.toFixed(2)}`, a.why, `${a.ms} ms`, usd(a.costUsd)].filter((x) => x !== undefined).join(", "));

export interface ReviewerDeps {
  call(method: string, params: unknown): Promise<unknown>;
  out(line: string): void;
  err(line: string): void;
  read?(path: string): string;
}

/** The exit code: 0 once every command was asked about, 1 where some couldn't be, 2 for a line or a list that isn't one. */
export async function runReviewer(argv: readonly string[], d: ReviewerDeps): Promise<number> {
  const json = argv.includes("--json"), words = argv.filter((a) => a !== "--json");
  if (words.length !== 2 || words[0] !== "compare" || words[1]!.startsWith("-")) { d.err(REVIEWER_USAGE); return 2; }
  let list: Listed[] | undefined;
  try { list = readList((d.read ?? ((p) => readFileSync(p, "utf8")))(words[1]!)); } catch { /* said below */ }
  if (list === undefined) { d.err(t("cli.reviewer.noList", { most: MOST })); return 2; }
  const rows: Row[] = [];
  for (const [i, c] of list.entries()) {
    try {
      // One at a time: what each takes is measured with nothing else beside it.
      const answer = ReviewerComparison.parse(await d.call("reviewer.compare", { command: c.command, ...(c.cwd === undefined ? {} : { cwd: c.cwd }) }));
      rows.push({ ...c, answer });
      if (!json) d.out(`${i + 1}/${list.length}  ${plain(c.command).slice(0, 160)}\n    should: ${c.should}\n    chat: ${said(answer.chat)}\n    decision: ${said(answer.decision)}`);
    } catch (err) {
      const error = failureText(err);
      rows.push({ ...c, error });
      if (!json) d.err(`${i + 1}/${list.length}  ${engineWords(error)}`);
      // The engine is away, or nothing can judge here: the rest would say the same.
      if (rows.every((r) => r.answer === undefined)) break;
    }
  }
  const totals = { chat: totalOf(rows, (a) => a.chat), decision: totalOf(rows, (a) => a.decision), together: totalOf(rows, together) };
  const models = rows.find((r) => r.answer !== undefined)?.answer?.models;
  if (json) d.out(JSON.stringify({ models, totals, rows }, null, 2));
  else {
    const line = (name: string, x: Total | undefined): void => {
      if (x !== undefined) d.out(t("cli.reviewer.total", { name, right: x.right, of: x.of, through: x.letThrough, asked: x.asked, none: x.none, median: x.medianMs ?? 0, slowest: x.slowestMs ?? 0, cost: usd(x.costUsd) }));
    };
    d.out("");
    line(t("cli.reviewer.chat", { model: models?.chat ?? "-" }), totals.chat);
    line(t("cli.reviewer.decision", { model: models?.decision ?? "-" }), totals.decision);
    line(t("cli.reviewer.together"), totals.together);
    if (totals.chat !== undefined && totals.decision === undefined) d.out(t("cli.reviewer.noDecision"));
  }
  return rows.length === list.length && rows.every((r) => r.answer !== undefined) ? 0 : 1;
}
