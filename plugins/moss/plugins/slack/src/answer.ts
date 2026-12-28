// How the answers of Slack's own MCP server read. Slack documents the tools and not the text they answer with (docs/connectors.md), so this takes whatever
// carries the two things a message can't be without, its time (`ts`) and who wrote it, in the forms seen so far: a list of messages as data, or text with a
// `Message TS:` line under a heading that names the writer. Anything else is "not read", never "nothing new".

export interface SlackMessage { ts: string; user?: string; name?: string; text: string; /** It carries the line Slack puts under what an app sent for somebody. */ sentUsing?: true }
export interface ChannelPage { messages: SlackMessage[]; cursor?: string; /** The channel as Slack calls it. */ channel?: string }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const jsonOf = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };

const TS = /^\d{9,11}\.\d{4,6}$/;
const TS_LINE = /^[\s>*_-]*message[ _]ts[*_]*\s*:\s*[*_`]*(\d{9,11}\.\d{4,6})\b/i;
const HEAD_LINE = /^\s*(?:={3,}|-{3,}|#{1,4}\s|from\s*:|time\s*:|channel\s*:|permalink\s*:)/i;
const USER = /\b([UWB][A-Z0-9]{6,})\b/g;
const SENT_USING = /^\s*[*_]*sent using[*_]*\s*(?:<@|@)/im;
/** What an answer without a message says: a short line about there being none. */
const NONE = /\bno\b[^\n]{0,40}\bmess+ages?\b|\bnothing\b|\bempty\b|\b0 mess+ages\b/i;

/** The later of two message times. */
export const laterTs = (a: string, b: string): string => (isAfter(a, b) ? a : b);
export function isAfter(a: string, b: string): boolean {
  const [as = "", am = ""] = a.split("."), [bs = "", bm = ""] = b.split(".");
  return Number(as) !== Number(bs) ? Number(as) > Number(bs) : Number(am.padEnd(6, "0")) > Number(bm.padEnd(6, "0"));
}

const made = (m: SlackMessage): SlackMessage => (SENT_USING.test(m.text) ? { ...m, sentUsing: true } : m);

function fromData(list: readonly unknown[]): SlackMessage[] | undefined {
  const out = list.filter(isObject).flatMap((m): SlackMessage[] => {
    const ts = [m["ts"], m["message_ts"]].find((t): t is string => typeof t === "string" && TS.test(t));
    if (ts === undefined) return [];
    const u = m["user"], user = str(m["user_id"]) ?? str(m["author_user_id"]) ?? (isObject(u) ? str(u["id"]) : str(u)) ?? str(m["bot_id"]);
    const name = str(m["user_name"]) ?? str(m["author_name"]) ?? (isObject(u) ? str(u["real_name"]) ?? str(u["name"]) : undefined);
    return [made({ ts, text: str(m["text"]) ?? str(m["content"]) ?? "", ...(user === undefined ? {} : { user }), ...(name === undefined ? {} : { name }) })];
  });
  return out.length === 0 && list.length > 0 ? undefined : out;
}

function nameIn(head: string): string | undefined {
  const m = /(?:message from|from\s*:)\s*(.+)/i.exec(head)?.[1]?.replace(/\s+at\s+\d.*$/i, "").replace(/[<(].*$/, "").replace(/[*_=]/g, "").trim();
  return m === undefined || m === "" ? undefined : m.slice(0, 100);
}

function fromText(text: string): SlackMessage[] {
  const lines = text.split("\n"), at = lines.flatMap((l, i) => (TS_LINE.test(l) ? [i] : []));
  // A message begins at the headings right above its time.
  let blocks = at.map((i) => { let from = i; while (from > 0 && i - from < 5 && HEAD_LINE.test(lines[from - 1]!)) from--; return { from, i, ruled: lines.slice(from, i).some((l) => /^\s*={3,}/.test(l)) }; });
  // Where Slack rules its messages off, a line that only looks like a time belongs to the message it stands in.
  if (blocks.some((b) => b.ruled)) blocks = blocks.filter((b) => b.ruled);
  return blocks.map((b, n) => {
    const head = lines.slice(b.from, b.i).join("\n"), user = [...head.matchAll(USER)].at(-1)?.[1], name = nameIn(head);
    return made({ ts: TS_LINE.exec(lines[b.i]!)![1]!, text: lines.slice(b.i + 1, blocks[n + 1]?.from ?? lines.length).join("\n").trim(), ...(user === undefined ? {} : { user }), ...(name === undefined ? {} : { name }) });
  });
}

const cursorIn = (o: unknown): string | undefined => {
  if (!isObject(o)) return undefined;
  const meta = o["response_metadata"], plain = str(o["next_cursor"]) ?? str(o["cursor"]) ?? (isObject(meta) ? str(meta["next_cursor"]) : undefined);
  return plain ?? /cursor[^A-Za-z0-9+/=_-]{1,12}([A-Za-z0-9+/=_-]{4,1200})/i.exec(str(o["pagination_info"]) ?? "")?.[1];
};

/** One page of a channel; undefined where it can't be read. */
export function channelPage(text: string, structured?: unknown): ChannelPage | undefined {
  for (const o of [structured, jsonOf(text), text]) {
    const inner = isObject(o) ? o["messages"] : Array.isArray(o) || typeof o === "string" ? o : undefined;
    if (inner === undefined || (typeof o === "string" && o.trim() === "")) continue;
    const cursor = cursorIn(o), found = Array.isArray(inner) ? fromData(inner) : typeof inner === "string" ? fromText(inner) : undefined;
    if (found === undefined) continue;
    const said = typeof inner === "string" ? inner : "", channel = /^\s*channel\s*:\s*([^\n]+)/im.exec(said)?.[1]?.replace(/\s*\([^)]*\)\s*$/, "").trim();
    if (found.length === 0 && typeof inner === "string") {
      const rest = inner.split("\n").filter((l) => l.trim() !== "" && !/^\s*channel\s*:/i.test(l)).join("\n");
      if (rest !== "" && !(rest.length <= 300 && NONE.test(rest))) continue;
    }
    // A message nobody can be named for says nothing about who wrote: that is another form than any known.
    if (found.length > 0 && found.every((m) => m.user === undefined)) continue;
    return { messages: found, ...(cursor === undefined ? {} : { cursor }), ...(channel === undefined || channel === "" ? {} : { channel: channel.slice(0, 100) }) };
  }
  return undefined;
}

/** The messages a search found; undefined where the answer doesn't read. */
export function foundIn(text: string, structured?: unknown): ChannelPage | undefined {
  for (const o of [structured, jsonOf(text)]) {
    const r = isObject(o) ? o["results"] : undefined, list = isObject(r) ? r["messages"] : r;
    if (list === undefined) continue;
    const page = Array.isArray(list) ? channelPage("", { messages: list }) : typeof list === "string" ? channelPage(list) ?? (list.length <= 300 && NONE.test(list) ? { messages: [] } : undefined) : undefined;
    if (page !== undefined) return page;
  }
  return undefined;
}

/** Who wrote what a search found, where all of it is one person's: the signed-in person, for what they wrote themselves. */
export function oneWriter(text: string, structured?: unknown): string | undefined {
  for (const o of [structured, jsonOf(text), text]) {
    const r = isObject(o) ? o["results"] : typeof o === "string" ? o : undefined, list = isObject(r) ? r["messages"] : r;
    const found = Array.isArray(list) ? list.filter(isObject).map((m) => str(m["author_user_id"]) ?? str(m["user_id"])) : typeof list === "string" ? [...list.matchAll(/^from\s*:[^\n]*$/gim)].map((l) => [...l[0].matchAll(/\b([UW][A-Z0-9]{6,})\b/g)].at(-1)?.[1]) : [];
    const ids = new Set(found);
    if (found.length > 0 && ids.size === 1 && found[0] !== undefined) return found[0];
  }
  return undefined;
}

/** A person or a channel as Slack's search names it. The first name is the one that is shown. */
export interface Named { id: string; names: string[] }
const ID = { person: /\b(?=[A-Z0-9]*\d)([UW][A-Z0-9]{6,})\b/g, channel: /\b(?=[A-Z0-9]*\d)([CG][A-Z0-9]{6,})\b/g };
const NAME_KEYS = ["display_name", "real_name", "name", "user_name", "username", "channel_name"];
const NAME_LINE = /^[\s>*_-]*(display name|real name|full name|name|user ?name|handle|channel|user)[*_]*\s*:\s*(.+)$/i;
const NO_ONE = /\bno\b[^\n]{0,40}\b(?:results?|users?|people|channels?|mess+ages?|matche?s?)\b|\b0 (?:results?|users?|channels?)\b|\bnothing\b/i;
const plain = (s: string): string => s.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[<(][^<(]*$/, "").replace(/[*_`]/g, "").replace(/^[\s#@]+/, "").replace(/\s+/g, " ").trim().slice(0, 100);

/** Whom or what a search found; undefined where the answer has none of the forms known. */
export function namedIn(kind: "person" | "channel", text: string, structured?: unknown): Named[] | undefined {
  const found = new Map<string, string[]>(), idsIn = (s: string): string[] => [...s.matchAll(ID[kind])].map((m) => m[1]!);
  const add = (id: string, names: (string | undefined)[]): void => { const had = found.get(id) ?? []; for (const n of names) if (n !== undefined && n !== "" && !had.includes(n)) had.push(n); if (had.length > 0) found.set(id, had); };
  const texts: string[] = [];
  let lists = 0;
  const walk = (v: unknown, depth: number): void => {
    if (typeof v === "string") { texts.push(v); return; }
    if (depth > 5) return;
    if (Array.isArray(v)) { lists++; for (const x of v) walk(x, depth + 1); return; }
    if (!isObject(v)) return;
    const id = [v["id"], v["user_id"], v["channel_id"]].find((x): x is string => typeof x === "string" && idsIn(x)[0] === x), profile = isObject(v["profile"]) ? v["profile"] : {};
    if (id === undefined) { for (const x of Object.values(v)) walk(x, depth + 1); return; }
    add(id, [...NAME_KEYS.map((k) => str(profile[k])), ...NAME_KEYS.map((k) => str(v[k]))].map((n) => (n === undefined ? undefined : plain(n))));
  };
  const data = structured ?? jsonOf(text);
  if (data === undefined) texts.push(text); else walk(data, 0);
  for (const t of texts) {
    const lines = t.split("\n"), ruled = lines.some((l) => /^\s*(?:#{2,4}\s*result|={3,}|-{3,})/i.test(l));
    // One block for each that was found: at a heading, else at an empty line, else each line for itself.
    const blocks = (ruled ? t.split(/^(?=\s*(?:#{2,4}\s*result|={3,}|-{3,}))/im) : t.split(/\n\s*\n/)).flatMap((b) => (lines.length > 1 && new Set(idsIn(b)).size > 1 && !NAME_LINE.test(b.split("\n").find((l) => l.trim() !== "") ?? "") ? b.split("\n") : [b]));
    for (const b of blocks) {
      const id = /\bid\W{1,6}([A-Z0-9]{7,})/i.exec(b)?.[1], one = id !== undefined && idsIn(id)[0] === id ? id : idsIn(b)[0];
      if (one === undefined) continue;
      const said = b.split("\n").flatMap((l) => { const m = NAME_LINE.exec(l), n = m === null ? "" : plain(m[2]!); return n === "" || n === one ? [] : [{ first: /display/i.test(m![1]!), n }]; });
      add(one, said.length > 0 ? [...said.filter((x) => x.first), ...said.filter((x) => !x.first)].map((x) => x.n) : [plain(b.slice(0, b.indexOf(one)).split("\n").at(-1)!.replace(/^[\s*•\d.-]+/, ""))]);
    }
  }
  if (found.size > 0) return [...found].map(([id, names]) => ({ id, names }));
  return texts.some((t) => t.length <= 600 && NO_ONE.test(t)) || (lists > 0 && texts.length === 0) ? [] : undefined;
}
