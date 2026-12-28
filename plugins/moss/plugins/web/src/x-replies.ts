import { COMMENTS_MAX, oneLine, renderComments, type CoreFetch, type DocComment, type PostCtx, type WebDocument } from "@waifucave/clover-web/media";
import { publicAddress } from "./preview";

type Fields = Record<string, unknown>;
const fields = (v: unknown): Fields => v && typeof v === "object" && !Array.isArray(v) ? v as Fields : {};
const list = (v: unknown): Fields[] => Array.isArray(v) ? v.map(fields) : [];
const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
const numberOf = (n: number) => `${n} ${n === 1 ? "reply" : "replies"}`;
const connect = "connect your own X API account under Settings → Keys and sign-ins → Web search and fetch to read recent replies";

export interface XOptions { requested: boolean; api?: CoreFetch }

/** Search is limited to direct replies from the past week. An empty page is not a lifetime count. */
function replies(body: Fields, id: string): DocComment[] {
  const users = new Map(list(fields(body.includes).users).map(u => [u.id, u.username]));
  const result: DocComment[] = [];
  const seen = new Set<string>();
  for (const row of list(body.data)) {
    if (typeof row.id !== "string" || !/^\d+$/.test(row.id) || seen.has(row.id)) continue;
    if (!list(row.referenced_tweets).some(ref => ref.type === "replied_to" && ref.id === id)) continue;
    const text = fields(row.note_tweet).text ?? row.text;
    if (typeof text !== "string" || !text.trim()) continue;
    const name = users.get(row.author_id);
    result.push({
      author: typeof name === "string" ? `@${oneLine(name)}` : "X user",
      ...(typeof row.created_at === "string" ? { date: oneLine(row.created_at) } : {}),
      text: `${text}\nhttps://x.com/i/web/status/${row.id}`,
    });
    seen.add(row.id);
    if (result.length === COMMENTS_MAX) break;
  }
  return result;
}

/** The SDK appends its own anonymous-only footer. Replace that footer alone, never the post's text. */
export async function xReplies(doc: WebDocument, ctx: PostCtx, id: string, tweet: Fields, options: XOptions, json: (res: Response) => Promise<unknown>) {
  let total = count(tweet.reply_count) ?? count(tweet.conversation_count);
  const finish = (line: string, rows: DocComment[] = []) => {
    const section = rows.length ? renderComments(rows, total).markdown : "## Comments";
    doc.facts.comments = { included: rows.length, replies: 0, ...(total === undefined ? {} : { total }) };
    doc.facts.notes = doc.facts.notes.filter(n => !n.includes("gives no replies without a sign-in"));
    doc.markdown = doc.markdown.replace(/\n\n## Comments\n\nX shows a post's replies only to a signed-in reader\.\s*$/, "");
    doc.markdown += `\n\n${section}\n\n${line}\n`;
    return line;
  };
  const unread = () => total === undefined ? "X replies could not be read" : `X reports ${numberOf(total)} that could not be read`;
  if (total === 0) return finish("X reports no replies.");
  if (!options.requested) return finish(total === undefined ? "X replies were not requested." : `X reports ${numberOf(total)} — replies were not requested.`);
  const api = options.api;
  if (!api) return finish(`${unread()} — ${connect}.`);
  if (!publicAddress("https://api.x.com", "https://api.x.com", ctx.blocked())) return finish(`${unread()} because api.x.com is blocked.`);
  const get = async (path: string) => {
    const res = await api(`https://api.x.com/2/tweets/${path}`, { signal: ctx.signal, redirect: "error" });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      if (res.status === 401) throw Object.assign(new Error("X sign-in required"), { code: "no_credential" });
      throw new Error("X did not return this page.");
    }
    return fields(await json(res));
  };
  try {
    if (total === undefined) {
      const post = fields((await get(`${id}?tweet.fields=public_metrics`)).data);
      if (post.id === id) total = count(fields(post.public_metrics).reply_count);
      if (total === 0) return finish("X reports no replies.");
    }
    const query = new URLSearchParams({
      query: `in_reply_to_tweet_id:${id}`, max_results: String(COMMENTS_MAX),
      "tweet.fields": "author_id,created_at,referenced_tweets,note_tweet", expansions: "author_id", "user.fields": "username",
    });
    const page = await get(`search/recent?${query}`);
    const rows = replies(page, id);
    if (!rows.length) {
      if (count(fields(page.meta).result_count) !== 0 || page.errors) return finish(`${unread()}.`);
      return finish(total === undefined ? "No replies found in the last seven days. The total is unknown." : `${unread()} in the last seven days of results.`);
    }
    const more = fields(page.meta).next_token || page.errors || (total !== undefined && rows.length < total);
    return finish(`Read ${numberOf(rows.length)} from the last seven days.${more ? " Some replies are missing." : ""}`, rows);
  } catch (error) {
    if (ctx.signal.aborted) throw error;
    return finish(fields(error).code === "no_credential" ? `${unread()} — ${connect}.` : `${unread()} through the X API.`);
  }
}
