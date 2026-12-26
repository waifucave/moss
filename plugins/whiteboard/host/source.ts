import { Database } from "bun:sqlite";
import { fromTable, fromText, type DataPage, type Source, type Cell } from "../shared/data";
import { extension } from "../shared/files";

// Only the bytes already read through MOSS files. Never open a source path for SQLite or accept a query.
export function readSource(source: Source, bytes: Uint8Array): DataPage {
  const ext = extension(source.name);
  if (ext === "csv" || ext === "json") return fromText(source, new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!["sqlite", "sqlite3", "db"].includes(ext)) throw new Error("Choose CSV, JSON or SQLite.");
  const db = Database.deserialize(bytes, { readonly: true, safeIntegers: true });
  try {
    const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name").all().map(row => row.name);
    const table = source.table ?? tables[0];
    if (!table || !tables.includes(table)) throw new Error("Choose a table in this SQLite file. " + tables.join(", "));
    const q = db.query('SELECT * FROM "' + table.replaceAll('"', '""') + '"');
    const rows = q.values().map(row => row.map((v): Cell => {
      if (v instanceof Uint8Array) return "[" + v.length + " bytes]";
      if (typeof v === "bigint") return Number.isSafeInteger(Number(v)) ? Number(v) : String(v);
      return v as Cell;
    }));
    return fromTable({ columns: q.columnNames, rows }, { ...source, table, tables });
  } finally { db.close(); }
}
