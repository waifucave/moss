// One cell of a notebook changed in its text (`src/tree/notebook.ts`).
import { expect, test } from "bun:test";
import { editNotebook } from "../../src/tree/notebook";

const NOTEBOOK = { cells: [{ id: "a", cell_type: "markdown", metadata: {}, source: ["# One\n", "two"] }, { id: "b", cell_type: "code", metadata: {}, source: "1", execution_count: 1, outputs: [] }], metadata: { language_info: { name: "python" } }, nbformat: 4, nbformat_minor: 5 };
const text = JSON.stringify(NOTEBOOK);

test("a cell replaced, its type changed with what only a code cell has, one inserted first or after another, one deleted; the rest as it was", () => {
  const cells = (input: Record<string, unknown>) => (JSON.parse(editNotebook(text, { new_source: "x", ...input }, "n.ipynb").after) as typeof NOTEBOOK).cells;
  const [a, b] = NOTEBOOK.cells;
  expect(cells({ cell_id: "a" })).toEqual([{ ...a!, source: "x" }, b!] as never);
  expect(cells({ cell_id: "b", cell_type: "markdown" })).toEqual([a!, { id: "b", cell_type: "markdown", metadata: {}, source: "x" }] as never);
  expect(cells({ cell_id: "a", cell_type: "code" })[0]).toEqual({ ...a!, cell_type: "code", source: "x", execution_count: null, outputs: [] } as never);
  expect(cells({ edit_mode: "insert", cell_type: "markdown" }).map((c) => c.source)).toEqual(["x", a!.source, "1"]);
  expect(cells({ edit_mode: "insert", cell_type: "code", cell_id: "a" }).map((c) => c.source)).toEqual([a!.source, "x", "1"]);
  expect(cells({ edit_mode: "delete", cell_id: "a" })).toEqual([b!] as never);
  expect(editNotebook(text, { new_source: "x", cell_id: "a" }, "n.ipynb").after).toBe(JSON.stringify({ ...NOTEBOOK, cells: [{ ...a!, source: "x" }, b!] }, null, 1));
});

test("what it can't do says why", () => {
  for (const [input, why] of [
    [{}, "needs cell_id"], [{ cell_id: "z" }, "no cell with the id z"], [{ edit_mode: "insert" }, "needs cell_type"], [{ edit_mode: "turn" }, "replace, insert or delete"],
    [{ cell_id: "a", cell_type: "raw" }, "code or markdown"], [{ cell_id: "a", new_source: 3 }, "new_source"],
  ] as const) expect(() => editNotebook(text, { new_source: "x", ...input }, "n.ipynb")).toThrow(why);
  expect(() => editNotebook("no", { new_source: "x", cell_id: "a" }, "n.ipynb")).toThrow("isn't valid JSON");
  for (const other of ["null", "[]", "{}"]) expect(() => editNotebook(other, { new_source: "x", cell_id: "a" }, "n.ipynb")).toThrow("isn't a notebook");
});
