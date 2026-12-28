// The complete wire vocabulary. Both ends rebuild every row from these fields.
// A batch is an array, with no envelope, sender, timestamp or per-call record.
export const switches = {
  tools: ["Tools", "Calls and failures by built-in tool. Plugins and connectors count as other."],
  failures: ["Failure reports", "Failure code, place in MOSS, MOSS version and system, with a count."],
  startup: ["Startup time", "How often the engine starts in each time range."],
} as const;
export type Category = keyof typeof switches;
export const categories = Object.keys(switches) as Category[];
export const maxRows = 32;
export const maxBytes = 4096;
export const maxCount = 65535;
const tool = ["Read", "Write", "Edit", "Bash", "Glob", "Grep", "Agent", "Task", "WebFetch", "WebSearch", "exec", "exec_command", "write_stdin", "apply_patch", "Sessions", "Glossary", "SendMessage", "ListSessions", "SettingsGet", "SettingsSearch", "SettingsSet", "other"] as const;
const code = ["ENOENT", "EACCES", "EPERM", "EIO", "ENOSPC", "EBUSY", "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "other"] as const;
const place = ["engine.parts", "engine.links", "sync.signIns", "sync.keys", "mount.restore"] as const;
const system = ["darwin", "linux", "win32", "other"] as const;
const range = ["under 1s", "1 to under 3s", "3 to under 10s", "10s or more"] as const;
const fields = {
  tools: { tool, result: ["ok", "failed"] },
  failures: { code, place, version: "version", system },
  startup: { range },
} as const;
type Field<T> = T extends readonly string[] ? T[number] : string;
export type Metric = { [K in Category]: { kind: K } & { [P in keyof typeof fields[K]]: Field<typeof fields[K][P]> } }[Category];
export type Row = Metric & { count: number };
export type FailurePlace = typeof place[number];
export function startupRange(ms: number) {
  return range[ms < 1000 ? 0 : ms < 3000 ? 1 : ms < 10000 ? 2 : 3];
}

export function cleanRow(input: unknown): Row | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const raw = input as Record<string, unknown>;
  const { kind, count } = raw;
  if (typeof kind !== "string" || !Object.hasOwn(fields, kind)
      || typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > maxCount) return;
  const row: Record<string, string | number> = { kind };
  for (const [key, domain] of Object.entries(fields[kind as Category])) {
    const value = raw[key];
    if (typeof value !== "string") return;
    if (domain === "version") {
      if (!/^(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})$/.test(value)) return;
      row[key] = value;
    } else if ((domain as readonly string[]).includes(value)) row[key] = value;
    else if ((domain as readonly string[]).includes("other")) row[key] = "other";
    else return;
  }
  return { ...row, count } as Row;
}

export function cleanBatch(input: unknown): Row[] {
  return Array.isArray(input) && input.length <= maxRows ? input.map(cleanRow).filter((r): r is Row => r !== undefined) : [];
}

// This block is checked verbatim in the public privacy page.
export function privacyFields(): string {
  return ["Each batch is a JSON array of up to " + maxRows + " totals. Each has a `count` from 1 to " + maxCount + " and one of these sets of fields.", ...categories.map(k =>
    "- **" + switches[k][0] + "** — `kind` = `" + k + "`, " + Object.entries(fields[k]).map(([key, domain]) =>
      "`" + key + "` = " + (domain === "version" ? "three numeric components of the MOSS release" : domain.map((x: string) => "`" + x + "`").join(", "))).join(". ") + "."
  )].join("\n");
}
