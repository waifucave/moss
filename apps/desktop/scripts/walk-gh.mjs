// The walk's stand-in for GitHub's own program (`gh`), found by the engine before the runner's: it answers the one question the engine
// asks (`gh api graphql`, packages/core/src/sessions/work/github.ts) with one open pull request for the branch `fix/cart-total`, from
// nothing but this file. It reaches no network and knows no sign-in.
const args = process.argv.slice(2);
if (args[0] !== "api" || args[1] !== "graphql") { console.error("the walk's gh answers only `gh api graphql`"); process.exit(1); }
let text = "";
for await (const c of process.stdin) text += c;
const { query = "", variables = {} } = JSON.parse(text || "{}");
const data = { rateLimit: { remaining: 4900, resetAt: "2030-01-01T00:00:00Z" } };
for (const m of query.matchAll(/\ba(\d+):repository/g)) {
  const i = m[1];
  const mine = variables[`b${i}`] === "fix/cart-total";
  const pr = {
    number: 41, title: "Count how many of each are in the cart", url: "https://github.com/example-shop/web-app/pull/41", state: "OPEN", isDraft: false, createdAt: "2026-12-24T09:00:00Z", closedAt: null, headRefOid: null,
    headRepositoryOwner: { login: "example-shop" }, repository: { nameWithOwner: "example-shop/web-app" }, additions: 1, deletions: 1,
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "PENDING", contexts: { checkRunCountsByState: [{ state: "SUCCESS", count: 3 }, { state: "IN_PROGRESS", count: 2 }], statusContextCountsByState: [] } } } }] },
  };
  data[`a${i}`] = { pullRequests: { nodes: mine ? [pr] : [] } };
}
console.log(JSON.stringify({ data }));
