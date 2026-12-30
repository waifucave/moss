// One cell of a notebook changed in its text (`NotebookEdit` on another environment, `tools.ts`): what the agent runtime's own tool does to a
// file of this computer's (`tools/impl/notebook-edit.ts`), on the text alone. Everything but the cell is carried as it is, and the file is
// written as that tool writes it. A cell is found by its id (nbformat 4.5 and later).
import { randomUUID } from "node:crypto";
import { ContractError } from "../contracts/common";

type Cell = Record<string, unknown>;
const invalid = (message: string): never => { throw new ContractError("invalid", message); };

export function editNotebook(before: string, input: Record<string, unknown>, path: string): { after: string; said: string } {
  const { cell_id: id, new_source: source, cell_type: type, edit_mode: mode = "replace" } = input;
  if (typeof source !== "string") return invalid("new_source is needed, as text");
  if (id !== undefined && typeof id !== "string") return invalid("cell_id is a cell's id, as text");
  if (type !== undefined && type !== "code" && type !== "markdown") return invalid("cell_type is code or markdown");
  if (mode !== "replace" && mode !== "insert" && mode !== "delete") return invalid("edit_mode is replace, insert or delete");
  if (mode === "insert" && type === undefined) return invalid("edit_mode insert needs cell_type");
  if (mode !== "insert" && id === undefined) return invalid(`edit_mode ${mode} needs cell_id`);
  let notebook: { cells?: unknown };
  try { notebook = JSON.parse(before) as { cells?: unknown }; } catch { return invalid(`${path} isn't valid JSON`); }
  if (notebook === null || typeof notebook !== "object" || !Array.isArray(notebook.cells)) return invalid(`${path} isn't a notebook (it has no list of cells)`);
  const cells = notebook.cells as Cell[];
  const at = id === undefined ? -1 : cells.findIndex((c) => c?.["id"] === id);
  if (id !== undefined && at < 0) return invalid(`no cell with the id ${id} is in ${path}`);
  let said: string;
  if (mode === "delete") {
    cells.splice(at, 1);
    said = `cell ${id} deleted`;
  } else if (mode === "insert") {
    const cell: Cell = { id: randomUUID(), cell_type: type, metadata: {}, source, ...(type === "code" ? { execution_count: null, outputs: [] } : {}) };
    cells.splice(at + 1, 0, cell);
    said = `${type as string} cell ${cell["id"] as string} inserted`;
  } else {
    const cell = cells[at]!;
    cell["source"] = source;
    if (type !== undefined && type !== cell["cell_type"]) {
      cell["cell_type"] = type;
      // What only a code cell has comes and goes with its type.
      if (type === "code") Object.assign(cell, { execution_count: null, outputs: [] });
      else { delete cell["execution_count"]; delete cell["outputs"]; }
    }
    said = `cell ${id} replaced`;
  }
  return { after: JSON.stringify(notebook, null, 1), said };
}
