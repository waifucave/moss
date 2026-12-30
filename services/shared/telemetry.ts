import { catalogModels } from "./telemetry-models";

// The complete wire vocabulary. Both ends rebuild every row from these fields.
// A batch is an array, with no envelope, sender, timestamp or per-call record.
export const switches = {
  tools: ["Tools", "Calls and failures by built-in tool. Plugins and connectors count as other."],
  failures: ["Failure reports", "Failure code, place in MOSS, MOSS version and system, with a count."],
  startup: ["Startup time", "How often the engine starts in each time range."],
  speed: ["How fast models answer", "Provider, model, and ranges for tokens a second and the wait for the first word, with a count. Your own servers and models MOSS doesn't list count as other."],
} as const;
export type Category = keyof typeof switches;
export const categories = Object.keys(switches) as Category[];
export const maxRows = 32;
export const maxBytes = 8192;
export const maxCount = 65535;
const tool = ["Read", "Write", "Edit", "Bash", "Glob", "Grep", "Agent", "Task", "WebFetch", "WebSearch", "exec", "exec_command", "write_stdin", "apply_patch", "Sessions", "Glossary", "SendMessage", "ListSessions", "SettingsGet", "SettingsSearch", "SettingsSet", "other"] as const;
const code = ["ENOENT", "EACCES", "EPERM", "EIO", "ENOSPC", "EBUSY", "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "other"] as const;
const place = ["engine.parts", "engine.links", "sync.signIns", "sync.keys", "mount.restore"] as const;
const system = ["darwin", "linux", "win32", "other"] as const;
const range = ["under 1s", "1 to under 3s", "3 to under 10s", "10s or more"] as const;
const tokensPerSecond = ["under 10", "10 to under 30", "30 to under 60", "60 to under 100", "100 to under 200", "200 or more"] as const;
const fields = {
  tools: { tool, result: ["ok", "failed"] },
  failures: { code, place, version: "version", system },
  startup: { range },
  speed: { provider: "provider", model: "model", tokensPerSecond, firstWord: range },
} as const;
/** The domains that are no short list, as the privacy page says them. */
const described = {
  version: "three numeric components of the MOSS release",
  provider: "a provider's id in MOSS's own catalog, or `other`",
  model: "a model's id in that provider's catalog, or `other`",
} as const;
type Field<T> = T extends readonly string[] ? T[number] : string;
export type Metric = { [K in Category]: { kind: K } & { [P in keyof typeof fields[K]]: Field<typeof fields[K][P]> } }[Category];
export type Row = Metric & { count: number };
export type FailurePlace = typeof place[number];
/** The range of a time: a start of the engine, the wait for a first word. */
export function startupRange(ms: number) {
  return range[ms < 1000 ? 0 : ms < 3000 ? 1 : ms < 10000 ? 2 : 3];
}

export function speedRange(perSecond: number) {
  return tokensPerSecond[perSecond < 10 ? 0 : perSecond < 30 ? 1 : perSecond < 60 ? 2 : perSecond < 100 ? 3 : perSecond < 200 ? 4 : 5];
}
const models = new Map(Object.entries(catalogModels).map(([provider, ids]) => [provider, new Set(ids.split(" "))]));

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
    } else if (domain === "provider") row[key] = models.has(value) ? value : "other";
    // (Its provider's field comes before it.)
    else if (domain === "model") row[key] = models.get(String(row.provider))?.has(value) === true ? value : "other";
    else if ((domain as readonly string[]).includes(value)) row[key] = value;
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
      "`" + key + "` = " + (typeof domain === "string" ? described[domain as keyof typeof described] : domain.map((x: string) => "`" + x + "`").join(", "))).join(". ") + "."
  )].join("\n");
}
