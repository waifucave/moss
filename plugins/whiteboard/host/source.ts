import { Database, SQLiteError } from "bun:sqlite";
import { fromTable, fromText, textOf, type DataPage, type Source, type Cell } from "../shared/data";
import { extension } from "../shared/files";

// Only the bytes already read through MOSS files. Never open a source path for SQLite or accept a query.
export function readSource(source: Source, bytes: Uint8Array): DataPage {
  const ext = extension(source.name);
  if (ext === "csv" || ext === "json") return fromText(source, textOf(bytes));
  if (!["sqlite", "sqlite3", "db"].includes(ext)) throw new Error("Choose CSV, JSON or SQLite.");
  if (new TextDecoder().decode(bytes.subarray(0, 15)) !== "SQLite format 3") throw new Error("This isn't a SQLite file.");
  // A database that writes ahead to a file beside it (most programs' do) says so in two bytes of its header, and can't be opened from memory
  // like that. What isn't in the file yet can't be read here: the page says so (`behind`); the file itself is whole.
  const file = bytes.slice(), behind = file[18] === 2 || file[19] === 2;
  if (file[18] === 2) file[18] = 1;
  if (file[19] === 2) file[19] = 1;
  let db: Database | undefined;
  try {
    db = Database.deserialize(file, { readonly: true, safeIntegers: true });
    const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name").all().map(row => row.name);
    const table = source.table ?? tables[0];
    if (!table || !tables.includes(table)) throw new Error("Choose a table in this SQLite file. " + tables.join(", "));
    const q = db.query('SELECT * FROM "' + table.replaceAll('"', '""') + '"');
    const rows = q.values().map(row => row.map((v): Cell => {
      if (v instanceof Uint8Array) return "[" + v.length + " bytes]";
      if (typeof v === "bigint") return Number.isSafeInteger(Number(v)) ? Number(v) : String(v);
      return v as Cell;
    }));
    return fromTable({ columns: q.columnNames, rows }, { ...source, table, tables, ...(behind ? { behind: true as const } : {}) });
  } catch (e) {
    if (e instanceof SQLiteError) throw new Error("This SQLite file can't be read. It may be damaged or cut short.");
    throw e;
  } finally { db?.close(); }
}
