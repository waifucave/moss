// What a routine that waits for a mail watches: Gmail's own search, asked for what came lately, through Google's `search_threads`. A mail is new when its id
// wasn't there before; the texts of the new ones come by `get_message`. (Google's search takes days, not moments, so a time alone couldn't tell.)
//
// Google counts one search as 10 of the 5,000 requests an app of the person's own has in a day (https://developers.google.com/workspace/gmail/api/reference/quota),
// and the bots' own work with mail is counted there too. So all the routines together stay within `DAY_SEARCHES`: the more of them, the less often each looks.
import { asksForRest, cutMessage, holdsWords, often, readEvery, readWords, shapeOf, when, type LookFailure, type LookFound, type MessageSource, type ReadTool } from "@waifucave/moss-plugin-sdk/message-watch";
import { labelsIn, oneMail, oneThread, threadsPage, type Mail, type MailThread } from "./answer";

export const EVERY_MS = 15 * 60_000;
export const EVERY_LEAST_MS = 10 * 60_000;
export const DAY_SEARCHES = 200;
const DAY_MS = 24 * 3_600_000, PAGE = 50, PAGES = 3, THREADS_READ = 10, MAILS_READ = 20, KNOWN_MOST = 3_000;
/** A mail's own date may be off by as much and it is still new. */
const DATE_OFF_MS = DAY_MS;

export interface MailFields { from?: string; subject?: string; label?: string; everyMs: number }
/** Since when it waits, and the mails (and long threads, with their length) that were there already. */
export interface MailMark { since: number; at: number; known: string[] }

function fields(raw: Record<string, unknown>): MailFields {
  const [from, subject, label] = (["from", "subject", "label"] as const).map((k) => {
    const v = readWords(raw, k);
    if (v !== undefined && /["(){}]/.test(v)) throw new Error(`\`${k}\` is plain words, without quotes or brackets`);
    return v;
  });
  if (from === undefined && subject === undefined && label === undefined) throw new Error("Say which mail to wait for: `from`, `subject` or `label`, one at least");
  return { everyMs: readEvery(raw["every"], { usual: EVERY_MS, least: EVERY_LEAST_MS }), ...(from === undefined ? {} : { from }), ...(subject === undefined ? {} : { subject }), ...(label === undefined ? {} : { label }) };
}

const day = (at: number): string => new Date(at).toISOString().slice(0, 10).replaceAll("-", "/");
/** Gmail's own words for it. Two days back: its days begin at a midnight that isn't said to be whose. */
export const queryOf = (f: MailFields, since: number): string => [
  ...(f.from === undefined ? [] : [`from:(${f.from})`]), ...(f.subject === undefined ? [] : [`subject:(${f.subject})`]), ...(f.label === undefined ? [] : [`label:"${f.label}"`]),
  "-in:sent", "-from:me", `after:${day(since - 2 * DAY_MS)}`,
].join(" ");

const labelKey = (s: string): string => s.toLocaleLowerCase().replace(/[\s/_-]+/g, "-");
const refusal = (said: string): LookFailure => (asksForRest(said) ? { why: "it asks MOSS to look less often for a while", rate: true }
  : /permission|unauthori[sz]ed|forbidden|insufficient|scope/i.test(said) ? { why: "the person's sign-in doesn't cover reading mail", now: true } : { why: `it refused the look (its answer was ${shapeOf(said)})` });
const unread = (text: string, structured: unknown): LookFailure => ({ why: `its answer has a form MOSS doesn't know (${shapeOf(text, structured)}). That is for MOSS's makers to put right` });

/** A call's answer read, or why there is none. */
async function asked<T>(read: ReadTool, tool: string, input: Record<string, unknown>, form: (text: string, structured?: unknown) => T | undefined): Promise<{ got: T } | LookFailure> {
  const a = await read(tool, input);
  if (!a.ok) return { why: a.says, ...(a.why === "later" ? asksForRest(a.says) ? { rate: true as const } : { connection: true as const } : { now: true as const }) };
  if (a.failed === true) return refusal(a.text);
  const got = form(a.text, a.structured);
  return got === undefined ? unread(a.text, a.structured) : { got };
}

const what = (f: MailFields): string => `${f.from === undefined ? "a mail comes" : `${f.from} writes`}${f.subject === undefined ? "" : ` about “${f.subject}”`}${f.label === undefined ? "" : ` under the label ${f.label}`}`;
const who = (m: Mail): string => `${m.name === undefined ? "" : `${m.name} `}${m.sender === undefined ? "" : m.name === undefined ? m.sender : `<${m.sender.replace(/^.*<|>.*$/g, "")}>`}`.trim() || "somebody";
const words = (m: Mail): string => [`From: ${who(m)}${m.date === undefined ? "" : `, ${when(m.date)}`}`, `Subject: ${m.subject ?? "(none)"}`, ...(m.files === undefined ? [] : [`With: ${m.files.slice(0, 20).join(", ").slice(0, 500)}`]), `Gmail's id: ${m.id}`, "", cutMessage(m.body ?? "(no text)")].join("\n");
const longThread = (t: MailThread): string => `${t.id}:${t.count ?? 0}`;

export function gmailSource(): MessageSource<MailFields, MailMark> {
  return {
    type: "gmail", service: "Gmail", fields, betweenMs: 2_000,
    key: (f) => JSON.stringify([f.from, f.subject, f.label]),
    everyMs: (f, watches) => Math.max(f.everyMs, Math.ceil((watches * DAY_MS) / DAY_SEARCHES / 60_000) * 60_000),
    summary: (f, _label, every) => `When ${what(f)} in Gmail, looked at ${often(every)}`,
    says: (_f, _label, every) => `MOSS asks Gmail ${often(every)} for what is new, from now on; with more routines that wait for mail each looks less often. What the signed-in person sends never starts it. Google leaves out spam, and mail it finds confidential or suspicious.`,

    /** A label given by its id is written by its name, which Gmail's search takes and the person knows. */
    async resolve(raw, read) {
      const id = raw["label"];
      if (typeof id !== "string" || !/^Label_\w+$/.test(id.trim())) return raw;
      const l = await asked(read, "list_labels", {}, labelsIn), one = "why" in l ? undefined : l.got.find((x) => x.id === id.trim());
      return one === undefined ? raw : { ...raw, label: one.name };
    },

    async look(f, mark, read, now): Promise<LookFound<MailMark> | LookFailure> {
      if (mark === undefined && f.label !== undefined) {
        const l = await asked(read, "list_labels", {}, labelsIn);
        if ("why" in l) return l;
        const mine = labelKey(f.label);
        if (l.got.length > 0 && !l.got.some((x) => labelKey(x.name) === mine)) return { why: `there is no label "${f.label}" in it. Its labels: ${l.got.filter((x) => !/^CATEGORY_|^[A-Z_]+$/.test(x.name)).slice(0, 30).map((x) => x.name).join(", ").slice(0, 600) || "none of the person's own"}`, now: true };
      }
      const threads: MailThread[] = [];
      let next: string | undefined, pages = 0;
      do {
        const p = await asked(read, "search_threads", { query: queryOf(f, mark?.at ?? now), pageSize: PAGE, ...(next === undefined ? {} : { pageToken: next }) }, threadsPage);
        if ("why" in p) return p;
        threads.push(...p.got.threads);
        next = p.got.next;
        pages++;
      } while (next !== undefined && pages < PAGES);

      const known = new Set(mark?.known), since = mark?.since ?? now;
      const seen = (id: string): void => { known.delete(id); known.add(id); };
      const note = (): MailMark => ({ since, at: now, known: [...known].slice(-KNOWN_MOST) });
      if (mark === undefined) {
        for (const t of threads) { for (const m of t.mails) seen(m.id); if ((t.count ?? 0) > t.mails.length) seen(longThread(t)); }
        return { mark: note(), messages: [] };
      }

      const fresh: Mail[] = [];
      let readThreads = 0, more = false, labels: string[] | undefined;
      /** The person's own mail never counts, and in a thread only what was asked for does: Gmail answers whole threads. */
      const counts = async (m: Mail, alone: boolean): Promise<boolean> => {
        if (m.labels?.some((l) => l === "SENT" || l === "DRAFT") === true) return false;
        if (alone) return true;
        if (f.from !== undefined && !holdsWords(`${m.name ?? ""} ${m.sender ?? ""}`, f.from)) return false;
        if (f.label === undefined || m.labels === undefined) return true;
        if (labels === undefined) {
          const l = await asked(read, "list_labels", {}, labelsIn), mine = labelKey(f.label);
          labels = "why" in l ? [] : l.got.filter((x) => labelKey(x.name) === mine).map((x) => x.id);
        }
        return labels.length === 0 || m.labels.some((l) => labels!.includes(l));
      };
      for (const t of threads) {
        const long = (t.count ?? 0) > t.mails.length && !known.has(longThread(t));
        let mails = t.mails, late = DATE_OFF_MS;
        // A long thread shows five of its mails: a new one may be among the others.
        if (long) {
          if (readThreads++ >= THREADS_READ) { more = true; continue; }
          const whole = await asked(read, "get_thread", { threadId: t.id, messageFormat: "MINIMAL" }, oneThread);
          if ("why" in whole) return whole;
          mails = whole.got.mails;
          late = 3_600_000;
        }
        for (const m of mails) {
          const isNew = !known.has(m.id) && (m.date === undefined || m.date > since - late);
          seen(m.id);
          if (isNew && await counts(m, mails.length === 1)) fresh.push({ ...m, thread: t.id });
        }
        if ((t.count ?? 0) > t.mails.length) seen(longThread(t));
      }
      fresh.sort((a, b) => (a.date ?? 0) - (b.date ?? 0));
      if (fresh.length > MAILS_READ) more = true;
      const messages: string[] = [];
      for (const m of fresh.slice(-MAILS_READ)) {
        const whole = await asked(read, "get_message", { messageId: m.id, messageFormat: "PLAIN_TEXT" }, oneMail);
        // The person has to sign in, or Google asks for rest: the mail is told with the next look, whole.
        if ("why" in whole && (whole.now === true || whole.rate === true || whole.connection === true)) return whole;
        messages.push(words("why" in whole ? m : { ...m, ...whole.got }));
      }
      return { mark: note(), messages, ...(more || (next !== undefined && messages.length > 0) ? { more: true as const } : {}) };
    },
  };
}
