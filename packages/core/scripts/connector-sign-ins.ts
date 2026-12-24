// Whether a service of MOSS's connector list begins a sign-in from MOSS: the engine's own way in (the agent runtime's sign-in) up to the maker's own page, and
// no further. Nobody signs in, there is no account, and what the service answered is kept in memory only. (Beginning one tells the service of the app, as every
// sign-in there does.) One `[sign-in]` line per service: where its page is, what it answered and its title; no address with its query, no code and no key.
//   bun packages/core/scripts/connector-sign-ins.ts [id …]      (without ids: those the list says nobody has tried)
import { createMemoryMcpOAuthStore, startMcpOAuthLogin } from "@waifucave/clover-agent-runtime/mcp-auth";
import { CONNECTORS } from "../src/registry/connector-list";

const ids = process.argv.slice(2);
const chosen = CONNECTORS.filter((c) => c.access === "sign-in" && c.heldBack === undefined && (ids.length === 0 ? c.limit?.includes("hasn't been tried") === true : ids.includes(c.id)));
if (chosen.length === 0) throw new Error("no such service in the list");
const short = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 160);

for (const c of chosen) {
  const said: Record<string, unknown> = {};
  try {
    const login = await startMcpOAuthLogin({ serverUrl: c.address, store: createMemoryMcpOAuthStore() });
    try {
      said.begins = true;
      said.page = login.authorizeOrigin;
      const res = await fetch(login.authUrl, { redirect: "follow", signal: AbortSignal.timeout(30_000) });
      const at = new URL(res.url), text = await res.text();
      const words = short(text.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " "));
      Object.assign(said, { status: res.status, ends: `${at.host}${at.pathname}`, title: short(/<title[^>]*>([^<]*)/i.exec(text)?.[1] ?? ""), words, refused: at.searchParams.get("error") ?? undefined });
    } finally {
      login.cancel();
    }
  } catch (err) {
    said.begins = said.begins ?? false;
    said.why = `${(err as { code?: string }).code ?? ""} ${short(err instanceof Error ? err.message : String(err))}`.trim();
  }
  console.log(`[sign-in] ${c.id} ${JSON.stringify(said)}`);
}
console.log(`[sign-in] ${chosen.length} services asked`);
process.exit(0);
