// How the answers of Google's Gmail MCP server read (its reference: https://developers.google.com/workspace/gmail/api/reference/mcp). It answers with data; an
// empty object is "none", not an error. What has another form is "not read", never "nothing new".

export interface Mail { id: string; thread?: string; sender?: string; name?: string; date?: number; labels?: string[]; subject?: string; body?: string; files?: string[] }
export interface MailThread { id: string; count?: number; mails: Mail[] }
export interface ThreadsPage { threads: MailThread[]; next?: string }

type Fields = Record<string, unknown>;
const isObject = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

/** The answer's data, wherever it stands. */
function dataOf(text: string, structured: unknown): Fields | undefined {
  if (isObject(structured) && Object.keys(structured).length > 0) return structured;
  if (text.trim() === "") return isObject(structured) ? structured : undefined;
  try { const v: unknown = JSON.parse(text); return isObject(v) ? v : undefined; } catch { return undefined; }
}

function mailOf(v: unknown): Mail | undefined {
  if (!isObject(v)) return undefined;
  const id = str(v["id"]);
  if (id === undefined) return undefined;
  const sent = str(v["internalDate"]) !== undefined ? Number(v["internalDate"]) : Date.parse(str(v["date"]) ?? ""), sender = str(v["sender"]);
  const names = Array.isArray(v["addressDisplayNames"]) ? v["addressDisplayNames"].filter(isObject) : [];
  const own = sender === undefined ? undefined : names.find((n) => Object.values(n).some((x) => typeof x === "string" && x.toLowerCase() === (/<([^>]+)>/.exec(sender)?.[1] ?? sender).toLowerCase()));
  const name = own === undefined ? undefined : str(own["displayName"]) ?? str(own["name"]), files = Array.isArray(v["attachments"]) ? v["attachments"].filter(isObject).flatMap((a) => str(a["filename"]) ?? []) : [];
  const thread = str(v["threadId"]), subject = str(v["subject"]), body = str(v["plaintextBody"]) ?? str(v["snippet"]);
  return {
    id, ...(thread === undefined ? {} : { thread }), ...(sender === undefined ? {} : { sender }), ...(name === undefined ? {} : { name }), ...(Number.isFinite(sent) ? { date: sent } : {}),
    ...(Array.isArray(v["labelIds"]) ? { labels: v["labelIds"].filter((l): l is string => typeof l === "string") } : {}),
    ...(subject === undefined ? {} : { subject }), ...(body === undefined ? {} : { body }), ...(files.length === 0 ? {} : { files }),
  };
}

function threadOf(v: unknown): MailThread | undefined {
  if (!isObject(v)) return undefined;
  const id = str(v["id"]);
  if (id === undefined) return undefined;
  const count = Number(v["messageCount"]);
  return { id, mails: (Array.isArray(v["messages"]) ? v["messages"] : []).flatMap((m) => mailOf(m) ?? []), ...(Number.isInteger(count) && count > 0 ? { count } : {}) };
}

export function threadsPage(text: string, structured?: unknown): ThreadsPage | undefined {
  const d = dataOf(text, structured);
  if (d === undefined) return undefined;
  const list = d["threads"], next = str(d["nextPageToken"]);
  if (list === undefined) return Object.keys(d).every((k) => ["nextPageToken", "resultCountEstimate", "omittedContent"].includes(k)) ? { threads: [], ...(next === undefined ? {} : { next }) } : undefined;
  if (!Array.isArray(list)) return undefined;
  const threads = list.flatMap((t) => threadOf(t) ?? []);
  // Threads without a mail in them, or mails without an id, are another form than Google's reference has.
  if (list.length > 0 && threads.every((t) => t.mails.length === 0)) return undefined;
  return { threads, ...(next === undefined ? {} : { next }) };
}
export const oneThread = (text: string, structured?: unknown): MailThread | undefined => threadOf(dataOf(text, structured));
export const oneMail = (text: string, structured?: unknown): Mail | undefined => mailOf(dataOf(text, structured));

/** The labels by their ids; undefined where the answer doesn't read. */
export function labelsIn(text: string, structured?: unknown): { id: string; name: string }[] | undefined {
  const d = dataOf(text, structured);
  if (d === undefined || (d["labels"] === undefined && Object.keys(d).length > 0)) return undefined;
  return (Array.isArray(d["labels"]) ? d["labels"] : []).filter(isObject).flatMap((l) => { const id = str(l["labelId"]) ?? str(l["id"]), name = str(l["name"]); return id === undefined || name === undefined ? [] : [{ id, name }]; });
}
