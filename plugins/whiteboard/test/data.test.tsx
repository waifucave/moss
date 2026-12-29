import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { fakeApi, fakeFiles, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { disk } from "../../creative/test/world";
import { DataEdit, DataView } from "../client";
import { csv, dataPage, fromTable, fromText, query, records, refreshed } from "../shared/data";
import { bytesOf, decode } from "../shared/files";
import { runTool } from "../host/tools";
import { readSource } from "../host/source";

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
