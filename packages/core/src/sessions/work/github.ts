// Pull requests, asked of GitHub with the person's own sign-in: the GitHub CLI's (`gh`) on this computer. MOSS never sees
// the key, stores none, and asks for none: with no `gh`, or one that isn't signed in, there is nothing to say and that is
// no error. Only `gh api graphql` (one question for many branches) and `gh pr create` (the person's press) are run.
import type { SessionPullRequest } from "@waifucave/moss-protocol";
import { run } from "./git";

/** One program run, as `run` gives it: a test gives recorded answers. */
export type GhRunner = (args: string[], o: { input?: string; cwd?: string; timeoutMs: number; signal?: AbortSignal; said?: (text: string) => void }) => Promise<{ ok: boolean; out: string; err: string; missing?: boolean }>;
export const personGh: GhRunner = (args, o) => run(["gh", ...args], { ...o, maxBytes: 4 * 1024 * 1024 });

/** One branch asked about: its pull requests in `owner/name`, made from a branch of one of `heads` (the owners whose copy it is). */
export interface BranchAsk { owner: string; name: string; branch: string; heads: readonly string[] }
/** One pull request asked about by its number, whoever's branch it is from. */
export interface NumberAsk { owner: string; name: string; number: number }
export type PullAsk = BranchAsk | NumberAsk;
export const askKey = (a: Pick<BranchAsk, "owner" | "name" | "branch"> | NumberAsk): string => `${a.owner.toLowerCase()}/${a.name.toLowerCase()}${"number" in a ? `!${a.number}` : `#${a.branch}`}`;

const PR_URL = /^https:\/\/github\.com\/([\w.-]{1,100})\/([\w.-]{1,100})\/pull\/([1-9]\d{0,8})$/;
/** What is asked about the pull request at this address; undefined for any other address. */
export function askOfUrl(url: string): NumberAsk | undefined {
  const m = PR_URL.exec(url);
  return m === null ? undefined : { owner: m[1]!, name: m[2]!, number: Number(m[3]) };
}
/** The pull requests a command of an agent's made: `gh pr create` prints the address of each on a line of its own, and of the one that is there already. */
export const makesPr = (command: string): boolean => /\bgh\b[^\n;&|]*\bpr\s+(?:create|new)\b/.test(command);
export const madePrs = (output: string): string[] => [...new Set(output.split("\n").map((l) => l.trim()).filter((l) => askOfUrl(l) !== undefined))].slice(-10);

/** A pull request with what decides whose it is. */
export interface FoundPr extends SessionPullRequest { closedAt?: number; createdAt: number; /** The last commit of its branch that it holds. */ head?: string }

export type AskAnswer =
  | { ok: true; found: Map<string, FoundPr[]>; remaining?: number; resetAt?: number }
  /** `signed-out`: no `gh`, or no sign-in. `limited`: GitHub's hourly limit. `failed`: no connection, or anything else. */
  | { ok: false; why: "signed-out" | "limited" | "failed" };

/** The most branches one question holds. */
export const ASK_MAX = 40;
const PER_BRANCH = 5;

const FIELDS = "number title url state isDraft createdAt closedAt headRefOid headRepositoryOwner{login} repository{nameWithOwner} additions deletions commits(last:1){nodes{commit{statusCheckRollup{state contexts(first:1){checkRunCountsByState{state count} statusContextCountsByState{state count}}}}}}";

/** One question for all of `asks`. */
export function askQuery(asks: readonly PullAsk[]): { query: string; variables: Record<string, string | number> } {
  const variables: Record<string, string | number> = {};
  const params: string[] = [];
  const parts = asks.map((a, i) => {
    if ("number" in a) {
      Object.assign(variables, { [`o${i}`]: a.owner, [`n${i}`]: a.name, [`p${i}`]: a.number });
      params.push(`$o${i}:String!,$n${i}:String!,$p${i}:Int!`);
      return `a${i}:repository(owner:$o${i},name:$n${i}){pullRequest(number:$p${i}){${FIELDS}}}`;
    }
    Object.assign(variables, { [`o${i}`]: a.owner, [`n${i}`]: a.name, [`b${i}`]: a.branch });
    params.push(`$o${i}:String!,$n${i}:String!,$b${i}:String!`);
    return `a${i}:repository(owner:$o${i},name:$n${i}){pullRequests(headRefName:$b${i},first:${PER_BRANCH},orderBy:{field:CREATED_AT,direction:DESC}){nodes{${FIELDS}}}}`;
  });
  return { query: `query(${params.join(",")}){rateLimit{remaining resetAt} ${parts.join(" ")}}`, variables };
}

const CHECKS: Record<string, SessionPullRequest["checks"]> = { SUCCESS: "passed", FAILURE: "failed", ERROR: "failed", PENDING: "running", EXPECTED: "running" };
/** How many of a commit's checks there are, are over and failed, from GitHub's counts by state. */
const WAITS = new Set(["PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS", "WAITING"]);
const FAILS = new Set(["FAILURE", "ERROR", "TIMED_OUT", "STARTUP_FAILURE"]);
function countsOf(raw: unknown): SessionPullRequest["counts"] {
  const c = raw as { checkRunCountsByState?: unknown; statusContextCountsByState?: unknown } | null | undefined;
  const counts = { total: 0, done: 0, failed: 0 };
  for (const list of [c?.checkRunCountsByState, c?.statusContextCountsByState]) {
    for (const x of Array.isArray(list) ? list as { state?: unknown; count?: unknown }[] : []) {
      if (typeof x?.state !== "string" || typeof x.count !== "number" || !Number.isInteger(x.count) || x.count < 0) continue;
      counts.total += x.count;
      if (!WAITS.has(x.state)) counts.done += x.count;
      if (FAILS.has(x.state)) counts.failed += x.count;
    }
  }
  return counts.total === 0 ? undefined : counts;
}
const lines = (v: unknown): number | undefined => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined);
const time = (v: unknown): number | undefined => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : undefined; };

function prOf(raw: unknown, ask: PullAsk): FoundPr | undefined {
  const p = raw as { number?: unknown; title?: unknown; url?: unknown; state?: unknown; isDraft?: unknown; createdAt?: unknown; closedAt?: unknown; headRefOid?: unknown; headRepositoryOwner?: { login?: unknown } | null; repository?: { nameWithOwner?: unknown }; additions?: unknown; deletions?: unknown; commits?: { nodes?: { commit?: { statusCheckRollup?: { state?: unknown; contexts?: unknown } | null } }[] } } | null;
  const repo = p?.repository?.nameWithOwner;
  if (p === null || typeof p?.number !== "number" || typeof p.title !== "string" || typeof p.url !== "string" || !p.url.startsWith("https://") || p.url.length > 500 || typeof repo !== "string") return undefined;
  // Another person's fork may have a branch of the same name: its pull requests are theirs.
  // (An owner who changed their name answers under the new one: a branch of the repository asked is matched by where it is.)
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const head = p.headRepositoryOwner?.login;
  const mine = (h: string) => "number" in ask || ask.heads.some((o) => same(o, h)) || (same(h, repo.split("/")[0]!) && ask.heads.some((o) => same(o, ask.owner)));
  if (typeof head === "string" && !mine(head)) return undefined;
  const state = p.state === "MERGED" ? "merged" : p.state === "CLOSED" ? "closed" : p.state === "OPEN" ? (p.isDraft === true ? "draft" : "open") : undefined;
  if (state === undefined) return undefined;
  const rollup = p.commits?.nodes?.[0]?.commit?.statusCheckRollup;
  const checks = CHECKS[String(rollup?.state)], counts = countsOf(rollup?.contexts);
  const added = lines(p.additions), removed = lines(p.deletions);
  const closedAt = time(p.closedAt);
  return { number: p.number, repo: repo.slice(0, 200), title: p.title.slice(0, 300), url: p.url, state, ...(checks === undefined ? {} : { checks }), ...(counts === undefined ? {} : { counts }), ...(added === undefined || removed === undefined ? {} : { added, removed }), ...(closedAt === undefined ? {} : { closedAt }), ...(typeof p.headRefOid === "string" && /^[0-9a-f]{40,64}$/.test(p.headRefOid) ? { head: p.headRefOid } : {}), createdAt: time(p.createdAt) ?? 0 };
}

/** Asks about up to `ASK_MAX` branches and pull requests at once. A repository the person can't see answers none, not a failure. */
export async function askGithub(gh: GhRunner, asks: readonly PullAsk[]): Promise<AskAnswer> {
  const r = await gh(["api", "graphql", "--input", "-"], { input: JSON.stringify(askQuery(asks)), timeoutMs: 30_000 });
  if (r.missing) return { ok: false, why: "signed-out" };
  let data: Record<string, unknown> | undefined;
  try {
    const parsed = JSON.parse(r.out) as { data?: unknown };
    if (parsed.data !== null && typeof parsed.data === "object") data = parsed.data as Record<string, unknown>;
  } catch { /* no answer to read */ }
  // `gh` ends with an error when any one repository couldn't be read; the others' answers are there all the same.
  if (data === undefined) {
    const said = `${r.err}\n${r.out}`;
    if (/rate limit/i.test(said)) return { ok: false, why: "limited" };
    return { ok: false, why: /gh auth login|not logged in|authentication|HTTP 401|bad credentials|GH_TOKEN/i.test(said) ? "signed-out" : "failed" };
  }
  const limit = data.rateLimit as { remaining?: unknown; resetAt?: unknown } | undefined;
  const found = new Map<string, FoundPr[]>();
  asks.forEach((a, i) => {
    const at = data[`a${i}`] as { pullRequests?: { nodes?: unknown[] }; pullRequest?: unknown } | null | undefined;
    const nodes = "number" in a ? (at?.pullRequest ? [at.pullRequest] : []) : at?.pullRequests?.nodes ?? [];
    found.set(askKey(a), nodes.map((n) => prOf(n, a)).filter((p): p is FoundPr => p !== undefined));
  });
  const resetAt = time(limit?.resetAt);
  return { ok: true, found, ...(typeof limit?.remaining === "number" ? { remaining: limit.remaining } : {}), ...(resetAt === undefined ? {} : { resetAt }) };
}
