// pictures-code, full_window_scenes=data-page. The session's scripted provider gets the same tools that a real model gets.
// The evidence is in the open editors, including undo past each agent call, never in the provider's final text.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Cdp } from "../../../scripts/acceptance/cdp";
import type { Turn } from "./walk-model";

const title = "Reading room where the copy was last checked out";
const titles = ["The bay", "Night train", "Field notes", "Sea glass", "North star", "Tide table"];
const rooms = ["West", "East", "South", "North"];
const records = Array.from({ length: 10_000 }, (_, i) => [titles[i % titles.length], 1 + (i * 13 + Math.floor(i / 7)) % (i % 6 + 3), rooms[Math.floor(i / 6) % 4], 2016 + i % 10]);
const total = (rows: typeof records) => rows.reduce((n, row) => n + Number(row[1]), 0);
const format = (n: number) => n.toLocaleString("en-US");
const load = { calls: [{ tool: "Glossary", input: { load: "whiteboard" } }], pace: 0 };
export async function dataPageScene({ cdp, press, shoot, doc, turns, ask, shop, computer, history }: {
  cdp: Cdp; turns: Turn[]; shop: string; computer: string;
  press(what: string, selector: string, text?: string): Promise<void>;
  shoot(name: string, ready?: () => Promise<unknown>): Promise<void>;
  doc(selector: string): Promise<{ session: string } | undefined>;
  ask(words: string, turn: number): Promise<void>;
  history(): Promise<{ type: string; name?: string; callId?: string; isError?: boolean }[]>;
}) {
  const flow = "draw this flow", question = "how many per title?";
  writeFileSync(join(shop, "loans.csv"), [["Title", "Copies", title, "Year"], ...records].map(row => row.join(",")).join("\n") + "\n");
  const source = `home/${computer}/work/lantern/loans.csv`;
  turns.push({ phrase: flow, rounds: [load,
    { calls: [{ tool: "WhiteboardEdit", input: { diagram: ["Book returns -> Front desk -> Shelves"] } }], pace: 0 },
    { text: "The three stops are on the board.", pace: 0 },
  ] }, { phrase: question, rounds: [load,
    { calls: [{ tool: "DataPageRead", input: { path: source, limit: 3 } }], pace: 0 },
    { calls: [{ tool: "DataPageEdit", input: { source, view: { question: "How many copies per title?", label: "Title", measure: "Copies", chart: "bar" } } }], pace: 0 },
    { text: "The chart groups the copies by title. The table below it holds all 10,000 rows.", pace: 0 },
  ] });
  const until = async (selector: string) => {
    for (const limit = Date.now() + 30_000; Date.now() < limit;) {
      const d = await doc(selector);
      if (d) return d.session;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw new Error("Missing " + selector);
  };
  const open = async (kind: string) => {
    if (await doc(".cl-panel-tabs__new")) await press("New tab", ".cl-panel-tabs__new");
    else await press("Panel", "button.cl-panel-toggle[aria-label=Panel]");
    await until("[data-panel-options]");
    if (await doc("[data-more-panels]")) await press("More", "[data-more-panels]");
    await press(kind, `[data-panel-option="whiteboard#${kind}"]`);
  };
  let id: string;
  const read = <T>(js: string) => cdp.evaluate(id, js) as Promise<T>;
  const click = async (selector: string) => {
    const at = await cdp.centerOf(id, selector);
    if (!at) throw new Error("Missing " + selector);
    await cdp.click(id, at.x, at.y);
  };
  const button = (label: string) => click(`button[aria-label="${label}"]`);
  const check = async (js: string, message: string) => { if (!await read<boolean>(js)) throw new Error(message); };
  const called = async (tool: string) => {
    const events = await history();
    const call = events.find(e => e.type === "tool_call" && e.name?.includes(tool));
    const result = call && events.find(e => e.type === "tool_result" && e.callId === call.callId);
    if (!result || result.isError) throw new Error(tool + (result ? " returned an error" : " did not return a result"));
    console.log("Session tool completed", tool);
  };
  const choose = async (label: string, value: string) => {
    await read(`(() => { const el = document.querySelector('select[aria-label="${label}"]'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  };
  if (!await doc(".wb-plane")) await open("whiteboard");
  id = await until(".wb-plane");
  // When both scenes run together, undo the hand-drawn example to get the same empty, clean tab.
  for (let i = 0; i < 32 && await read<boolean>("!!document.querySelector('.wb .moss-quiet__dot')"); i++) await button("Undo");
  await check("!document.querySelector('[data-object]')", "The flow needs an empty board");
  await ask(flow + " on the whiteboard, from Book returns to Front desk to Shelves", 2);
  await called("WhiteboardEdit");
  await until('.wb-plane [aria-label="Front desk"]');
  await check("document.querySelectorAll('[data-object]').length === 5", "The flow needs three objects and two arrows");
  await click('[data-object][aria-label="Front desk"]');
  await button("Edit text");
  await until(".wb-label");
  await cdp.send("Input.insertText", { text: "Welcome desk" }, id);
  await read("document.querySelector('.wb-label').blur()");
  await until('[data-object][aria-label="Welcome desk"]');
  await shoot("whiteboard-person-edit");
  await button("Undo");
  await until('[data-object][aria-label="Front desk"]');
  await button("Undo");
  await check("!document.querySelector('[data-object]') && !document.querySelector('.moss-quiet__dot')", "Undo did not take away the agent's diagram");
  console.log("whiteboard: session made a flow, person relabelled it and undid both steps");

  await open("datapage");
  id = await until("[data-datapage] .dp-empty");
  const report = async () => {
    const size = await read<{ w: number; header: number; table: number; figures: number[]; rows: number; split: string[] }>(`(() => {
      const page = document.querySelector('.dp'), t = page.querySelector('.dp-table'), b = page.querySelector('.dp-header');
      return { w: page.clientWidth, header: b ? b.scrollWidth - b.clientWidth : 0, table: t ? t.scrollWidth - t.clientWidth : 0,
        figures: [...page.querySelectorAll('dd')].map(e => e.getBoundingClientRect().top), rows: page.querySelectorAll('tbody tr').length,
        split: [...page.querySelectorAll('th span')].filter(e => !e.textContent.includes(" ") && e.clientHeight > 22).map(e => e.textContent) };
    })()`);
    console.log("data page", JSON.stringify(size));
    if (size.header > 1 || size.table > 1 || size.split.length || new Set(size.figures).size > 1 || (size.rows && size.rows !== 50)) throw new Error("Data page is clipped or misaligned");
  };
  await shoot("data-empty-narrow", report);
  await press("Fill", "[data-panel-expand]");
  await shoot("data-empty-wide", report);
  await press("Split", "[data-panel-expand]");
  await ask("Of all the copies in loans.csv, " + question, 3);
  await called("DataPageRead");
  await called("DataPageEdit");
  await until(".dp-chart svg rect");
  const figures = async (rows: typeof records) => {
    const got = await read<string[]>("Array.from(document.querySelectorAll('.dp-report dd'), el => el.textContent)");
    if (got[0] !== format(rows.length) || got[1] !== format(total(rows))) throw new Error("Wrong filtered row count or total: " + got.join(", "));
  };
  await figures(records);
  await shoot("data-bars-narrow", report);
  await press("Fill", "[data-panel-expand]");
  await shoot("data-bars-wide", report);
  await choose("Chart", "line");
  await until(".dp-chart polyline");
  await press("Filter", ".dp-line button", "=Filter");
  await until('.dp-line select[aria-label="Column"]');
  await choose("Column", title);
  await click('input[aria-label="Value"]');
  await cdp.send("Input.insertText", { text: "West" }, id);
  await figures(records.filter(row => row[2] === "West"));
  await shoot("data-line-filter-wide", report);
  await press("Split", "[data-panel-expand]");
  await shoot("data-line-filter-narrow", report);
  for (let i = 0; i < 4; i++) await button("Undo");
  await until(".dp-chart svg rect");
  await figures(records);
  await button("Undo");
  await until(".dp-empty");
  await check("!document.querySelector('.dp-table') && !document.querySelector('.moss-quiet__dot')", "Undo did not take away the agent's page");
  console.log("data page: session made a page from 10000 rows, person changed chart and filter and undid both sets of edits");

  await press("Library", ".cl-sidebar__action", "Library");
  const library = await until(".cl-page__makes");
  const tiles = await cdp.evaluate(library, "Array.from(document.querySelectorAll('.cl-page__make-name'), e => e.textContent)") as string[];
  if (!["Whiteboard", "Data page"].every(t => tiles.includes(t))) throw new Error("Missing editor in Make something new");
  await shoot("library-editors");
}
