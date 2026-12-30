import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { fakeApi, fakeFiles, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { disk } from "../../creative/test/world";
import { DataEdit, DataView } from "../client";
import { csv, dataPage, emptyPage, fromTable, fromText, query, records, refreshed, whetherBehind } from "../shared/data";
import { bytesOf, decode } from "../shared/files";
import { runTool } from "../host/tools";
import { readSource } from "../host/source";
import { L, displayedError } from "../locales/words";
import ja from "../locales/ja.json" with { type: "json" };
import { EMPTY_STRINGS, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";

afterEach(cleanup);
const encode = (text: string) => new TextEncoder().encode(text);
const source = "work/books.csv", path = "work/titles.datapage";
const input = "Title,Copies,Floor\r\nCoast,12,North\r\nTides,2,North\r\nCoast,3,West\r\nPoems,,East\r\n";

test("CSV keeps escaped quotes, line breaks, leading zeroes and empty values", () => {
  expect(csv('\uFEFFid,name,notes\r\n001,"One, ""two""","red\nblue"\r\n002,Three,')).toEqual({
    columns: ["id", "name", "notes"], rows: [["001", 'One, "two"', "red\nblue"], ["002", "Three", ""]],
  });
  expect(() => csv('A,B\n"open')).toThrow();
  expect(() => fromText({ name: "books.csv" }, "A,A\n1,2")).toThrow();
  expect(() => fromText({ name: "books.csv" }, "A,B\n1")).toThrow();
});

test("JSON unites columns, keeps missing cells and reads the inline table form", () => {
  const d = records([{ item: "Tides", cost: -10 }, { name: "Jetty", cost: 0 }]);
  expect(d).toEqual({ columns: ["item", "cost", "name"], rows: [["Tides", -10, null], [null, 0, "Jetty"]] });
  expect(records(d)).toEqual(d);
  expect(query(fromTable(d)).average).toBe(-5);
  expect(() => records("free text")).toThrow();
});

test("search, filter, numeric sort and grouped sums agree on the visible rows", () => {
  const d = fromText({ name: "books.csv" }, input);
  const a = query({ ...d, sort: { column: "Copies" }, search: "NORTH" });
  expect(a.rows.map(row => row[1])).toEqual(["2", "12"]);
  expect(a).toMatchObject({ sum: 14, average: 7, count: 2 });
  const b = query({ ...d, filter: { column: "Copies", op: "above", value: "2" } });
  expect(b.groups).toEqual([{ label: "Coast", amount: 15 }]);
  expect(query(d).average).toBe(17 / 3);
  expect(query({ ...d, search: "missing" }).sum).toBeNull();
  expect(d.rows[0]![0]).toBe("Coast");
  expect(refreshed({ ...d, search: "Coast", sort: { column: "Floor" } }, fromTable({ columns: ["Title"], rows: [] }))).toMatchObject({ sort: null, search: "Coast" });
});

test("SQLite lists tables and reads a named table from a read-only copy without changing the source", async () => {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE books(title TEXT); CREATE TABLE "Copy ""count"""(title TEXT, copies INTEGER); INSERT INTO "Copy ""count""" VALUES ('Waves', 8)`);
  const bytes = db.serialize();
  db.close();
  const original = Buffer.from(bytes);
  const path = "work/books.sqlite";
  const d = disk({ [path]: bytes });
  const page = readSource({ name: path, table: 'Copy "count"' }, bytes);
  expect(page.source?.tables).toEqual(['Copy "count"', "books"]);
  expect(page.rows).toEqual([["Waves", 8]]);
  const ctx = { files: fakeFiles(d), current: async () => { throw new Error("no panel"); } };
  const read = await runTool(ctx, "DataPageRead", { path, table: "books" });
  expect(read.content[0]).toMatchObject({ text: expect.stringContaining("title") });
  await expect(runTool(ctx, "DataPageEdit", { path, data: { columns: ["A"], rows: [[1]] } })).rejects.toThrow("separate");
  expect(d.store.get(path)).toEqual(original);
  expect(() => readSource({ name: path, table: "not there" }, bytes)).toThrow("Choose a table");
});

test("a database that writes ahead to a file beside it is read as any other, and its bytes stay as they were", () => {
  const folder = mkdtempSync(join(tmpdir(), "whiteboard-")), file = join(folder, "売上.sqlite");
  const db = new Database(file);
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE sales(month TEXT, amount REAL); INSERT INTO sales VALUES ('1月', 10)");
  db.close();
  const bytes = new Uint8Array(readFileSync(file)), before = bytes.slice();
  rmSync(folder, { recursive: true });
  expect([bytes[18], bytes[19]]).toEqual([2, 2]);
  expect(readSource({ name: "売上.sqlite" }, bytes)).toMatchObject({ rows: [["1月", 10]], source: { behind: true } });
  expect(bytes).toEqual(before);
});

test("rows another program hasn't put in the database's own file yet are said to be missing, to the bot and on the page", async () => {
  const folder = mkdtempSync(join(tmpdir(), "whiteboard-")), file = join(folder, "sales.sqlite");
  const db = new Database(file);
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE sales(month TEXT, amount REAL); INSERT INTO sales VALUES ('May', 10); PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO sales VALUES ('June', 20)");
  const d = disk({ "work/sales.sqlite": new Uint8Array(readFileSync(file)), "work/sales.sqlite-wal": new Uint8Array(readFileSync(file + "-wal")) });
  db.close();
  rmSync(folder, { recursive: true });
  const ctx = { files: fakeFiles(d), current: async () => { throw new Error("no panel"); } };
  const read = async () => ((await runTool(ctx, "DataPageRead", { path: "work/sales.sqlite" })).content[0] as { text: string }).text;
  const said = await read();
  expect(said).toContain("The newest rows may be missing");
  expect(said).not.toContain("June");
  await runTool(ctx, "DataPageEdit", { path, source: "work/sales.sqlite" });
  const api = fakeApi({ pluginId: "whiteboard", files: fakeFiles(d) });
  render(<TestLayer pluginId="whiteboard" runtime={runtimeWith({ api: () => api })}><DataEdit props={{ id: "data", extension: "datapage", path }} /></TestLayer>);
  await act(() => settle());
  expect(screen.getByRole("note").textContent).toContain("The newest rows may be missing");
  // The program has closed: its file beside the database is gone, and nothing is missing.
  d.store.delete("work/sales.sqlite-wal");
  expect(await read()).not.toContain("may be missing");
});

test("a CSV as Excel saves it in Japan is read, and which encoding it was is said to the bot and on the page; UTF-8 stays UTF-8", async () => {
  // 月,金額,担当 / 1月,1200,髙橋① / ﾒﾓ,,"表, 裏" in Shift_JIS (with letters of Windows' own: 髙, ①, and 表 whose second byte is a backslash).
  const excel = new Uint8Array([
    0x8c, 0x8e, 0x2c, 0x8b, 0xe0, 0x8a, 0x7a, 0x2c, 0x92, 0x53, 0x93, 0x96, 0x0d, 0x0a,
    0x31, 0x8c, 0x8e, 0x2c, 0x31, 0x32, 0x30, 0x30, 0x2c, 0xfb, 0xfc, 0x8b, 0xb4, 0x87, 0x40, 0x0d, 0x0a,
    0xd2, 0xd3, 0x2c, 0x2c, 0x22, 0x95, 0x5c, 0x2c, 0x20, 0x97, 0xa0, 0x22, 0x0d, 0x0a,
  ]);
  const d = disk({ "work/売上.csv": excel, "work/utf8.csv": encode("月,金額\n1月,1200\n") });
  const ctx = { files: fakeFiles(d), current: async () => { throw new Error("no panel"); } };
  const read = async (path: string) => ((await runTool(ctx, "DataPageRead", { path })).content[0] as { text: string }).text;
  expect(readSource({ name: "売上.csv" }, excel)).toMatchObject({ columns: ["月", "金額", "担当"], rows: [["1月", "1200", "髙橋①"], ["ﾒﾓ", "", "表, 裏"]], source: { encoding: "shift_jis" } });
  expect(await read("work/売上.csv")).toContain("it was read as Shift_JIS");
  expect(await read("work/utf8.csv")).not.toContain("Shift_JIS");
  await runTool(ctx, "DataPageEdit", { path, source: "work/売上.csv" });
  const api = fakeApi({ pluginId: "whiteboard", files: fakeFiles(d) });
  render(<TestLayer pluginId="whiteboard" runtime={runtimeWith({ api: () => api })}><DataEdit props={{ id: "data", extension: "datapage", path }} /></TestLayer>);
  await act(() => settle());
  expect(screen.getByRole("note").textContent).toBe("Read as Shift_JIS");
  // Saved as UTF-8 since: a refresh reads that, and says nothing more.
  d.store.set("work/売上.csv", encode("月,金額,担当\n2月,5,林\n"));
  await runTool(ctx, "DataPageEdit", { path, refresh: true });
  expect(dataPage(decode(d.store.get(path)!))).toMatchObject({ rows: [["2月", "5", "林"]], source: { name: "売上.csv" } });
  expect(dataPage(decode(d.store.get(path)!)).source!.encoding).toBeUndefined();
});

test("of a database chosen with the picker, whose folder nobody can look into, only what is known is said", async () => {
  const page = { ...emptyPage(), columns: ["a"], source: { name: "a.db", behind: true as const } };
  const there = async () => ({ size: 9 }), gone = async () => null, off = async () => { throw new Error("away"); };
  expect((await whetherBehind(page, there)).source!.behind).toBe("unknown");
  const own = { ...page, source: { ...page.source, path: "work/a.db" } };
  expect([await whetherBehind(own, there), await whetherBehind(own, gone), await whetherBehind(own, off)].map(p => p.source!.behind)).toEqual([true, undefined, "unknown"]);
  setWindowStrings(ja);
  expect([L.behind, L.maybeBehind].map(s => s.includes("最新の行が含まれていない可能性"))).toEqual([true, true]);
  setWindowStrings(EMPTY_STRINGS);
  expect(L.maybeBehind).toStartWith("If another app is using this database");
});

test("a source of the wrong kind is said in plain words, for a bot and for the person", () => {
  const said = (name: string, bytes: Uint8Array) => { try { readSource({ name }, bytes); return "read"; } catch (e) { return displayedError((e as Error).message); } };
  // As Windows saves them in the West (Windows-1252; 0x92 is ’): most pass as Shift_JIS bytes, and are no Japanese.
  const western = (s: string) => Uint8Array.from(s, c => c === "’" ? 0x92 : c.charCodeAt(0));
  for (const s of ["Item,Price £\nTea,3", "Note\nit’s late", "Prénom,Âge\nZoé,7", "Año,Café\n1,2", "élève,note\nÉva,12", "Straße,25 °C\nGröße,1"])
    expect([s, said("a.csv", western(s))]).toEqual([s, "This file isn't saved as UTF-8 text. Save it as UTF-8 and choose it again."]);
  expect(said("a.csv", Uint8Array.of(...encode("数量は三つです,1"), 0xff))).toBe("This file isn't saved as UTF-8 text. Save it as UTF-8 and choose it again.");
  expect(said("a.json", encode("{oops"))).toBe("This isn't valid JSON.");
  expect(said("a.db", encode("not a database"))).toBe("This isn't a SQLite file.");
  const db = new Database(":memory:");
  db.exec("CREATE TABLE t(a TEXT)");
  for (let i = 0; i < 500; i++) db.run("INSERT INTO t VALUES (?)", ["x".repeat(200)]);
  const whole = db.serialize();
  db.close();
  expect(said("a.db", new Uint8Array(whole.subarray(0, 9000)))).toBe("This SQLite file can't be read. It may be damaged or cut short.");
});

test("a question becomes an offline page and its project source can be read again", async () => {
  const d = disk({ [source]: encode(input) });
  const ctx = { files: fakeFiles(d), current: async () => { throw new Error("no panel"); } };
  const view = { question: "Copies by title?", label: "Title", measure: "Copies", chart: "line", search: "Coast" };
  await runTool(ctx, "DataPageEdit", { path, source, view });
  const first = dataPage(decode(d.store.get(path)!));
  expect(first).toMatchObject({ ...view, source: { path: source } });
  expect(query(first).sum).toBe(15);
  d.store.delete(source);
  const read = await runTool(ctx, "DataPageRead", { path });
  expect(read.content[0]).toMatchObject({ text: expect.stringContaining("Copies by title?") });
  await expect(runTool(ctx, "DataPageEdit", { path, refresh: true })).rejects.toThrow();
  expect(dataPage(decode(d.store.get(path)!))).toEqual(first);
  d.store.set(source, encode("Title,Copies\nCoast,45\n"));
  await runTool(ctx, "DataPageEdit", { path, refresh: true });
  const next = dataPage(decode(d.store.get(path)!));
  expect(query(next).sum).toBe(45);
  expect(next.chart).toBe("line");
  expect(d.store.get(source)).toEqual(encode("Title,Copies\nCoast,45\n"));
});

test("a person edits an agent's saved page in the Library and sees the table, figures and chart change together", async () => {
  const d = disk({ [path]: bytesOf(fromText({ name: "books.csv", path: source }, input)), [source]: encode("Title,Copies,Floor\nTrees,57,North\n") });
  const api = fakeApi({ pluginId: "whiteboard", files: fakeFiles(d) });
  render(<TestLayer pluginId="whiteboard" runtime={runtimeWith({ api: () => api })}><DataEdit props={{ id: "data", extension: "datapage", path }} /></TestLayer>);
  await act(() => settle());
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
  press("Sort by Copies");
  const rows = () => within(screen.getByRole("table")).getAllByRole("row");
  expect(rows()[1]?.textContent).toContain("Poems");
  change("Search", "coast");
  expect(rows()).toHaveLength(3);
  expect(screen.getByText("15", { selector: "dd" })).toBeTruthy();
  press("Filter");
  change("Column", "Copies"); change("Comparison", "above"); change("Value", "4");
  expect(rows()).toHaveLength(2);
  change("Chart", "line");
  expect(screen.getByRole("img", { name: /Title, Copies, Coast 12/ }).querySelector("polyline")).toBeTruthy();
  await act(async () => { press("Save"); await settle(); });
  expect(dataPage(decode(d.store.get(path)!))).toMatchObject({ chart: "line", filter: { value: "4" } });
  change("Search", "");
  await act(async () => { press("Refresh source"); await settle(); });
  expect(rows()[1]?.textContent).toContain("Trees");
  press("Undo");
  expect(rows()[1]?.textContent).toContain("Coast");
});

for (const [ext, text] of [["csv", input], ["json", '[{"Title":"Coast","Copies":12}]']] as const) {
  test("a kept " + ext + " is readable without a writable file", async () => {
    let ask = 0;
    const props = { id: "kept", name: "Books." + ext, extension: ext, onNeed: (_: string, n: number) => { ask = n; } };
    const view = render(<DataView props={props} />);
    view.rerender(<DataView props={{ ...props, piece: { id: "kept", ask, at: 0, dataBase64: btoa(text) } }} />);
    await act(() => settle());
    expect(view.container.textContent).toContain("Coast");
  });
}

test("a kept Japanese Excel CSV shows Shift_JIS headings and rows", async () => {
  const data = Buffer.from([0x95,0x69,0x96,0xbc,0x2c,0x90,0x94,0x97,0xca,10,0x82,0xe8,0x82,0xf1,0x82,0xb2,0x2c,51,10]);
  let ask = 0;
  const props = { id: "kept", name: "Fruit.csv", extension: "csv", onNeed: (_: string, n: number) => { ask = n; } };
  const view = render(<DataView props={props} />);
  view.rerender(<DataView props={{ ...props, piece: { id: "kept", ask, at: 0, dataBase64: data.toString("base64") } }} />);
  await act(() => settle());
  expect(view.container.textContent).toContain("品名");
  expect(view.container.textContent).toContain("りんご");
});

test("a kept CSV from a Japanese Excel shows its words", async () => {
  // 月,金額 / 1月,1200 in Shift_JIS.
  const excel = new Uint8Array([0x8c, 0x8e, 0x2c, 0x8b, 0xe0, 0x8a, 0x7a, 0x0d, 0x0a, 0x31, 0x8c, 0x8e, 0x2c, 0x31, 0x32, 0x30, 0x30, 0x0d, 0x0a]);
  let ask = 0;
  const props = { id: "kept", name: "売上.csv", extension: "csv", onNeed: (_: string, n: number) => { ask = n; } };
  const view = render(<DataView props={props} />);
  view.rerender(<DataView props={{ ...props, piece: { id: "kept", ask, at: 0, dataBase64: btoa(String.fromCharCode(...excel)) } }} />);
  await act(() => settle());
  for (const word of ["月", "金額", "1月"]) expect(view.container.textContent).toContain(word);
  expect(view.container.textContent).not.toContain("\ufffd");
});
