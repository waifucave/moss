// Whether a service of MOSS's connector list begins a sign-in from MOSS: the engine's own way in (the agent runtime's sign-in) up to the maker's own page, and
// no further. Nobody signs in, there is no account, and what the service answered is kept in memory only. (Beginning one tells the service of the app, as every
// sign-in there does.) One `[sign-in]` line per service: where its page is, what it answered and its title; no address with its query, no code and no key.
//   bun packages/core/scripts/connector-sign-ins.ts <id …>      (held-back ones too, to see whether that is still so)
import { createMemoryMcpOAuthStore, startMcpOAuthLogin } from "@waifucave/clover-agent-runtime/mcp-auth";
import { MOSS_MCP_CLIENT_METADATA_URL } from "../src/agent/mcp/client-document";
import { CONNECTORS } from "../src/registry/connector-list";

const ids = process.argv.slice(2);
const chosen = CONNECTORS.filter((c) => c.access === "sign-in" && ids.includes(c.id));
if (chosen.length === 0) throw new Error("name the services by their ids in the list");
/** The page a browser would end on: each step's cookies go along to the same site's next one (some makers' sign-ins look for them), in memory only. */
async function follow(start: string): Promise<{ res: Response; at: URL }> {
  const kept: { host: string; pair: string }[] = [], signal = AbortSignal.timeout(30_000);
  for (let at = new URL(start), i = 0; ; i++) {
    const cookie = kept.filter((c) => at.hostname === c.host || at.hostname.endsWith(`.${c.host}`)).map((c) => c.pair).join("; ");
    const res = await fetch(at, { redirect: "manual", signal, headers: cookie === "" ? {} : { cookie } });
    for (const c of res.headers.getSetCookie()) kept.push({ host: /;\s*domain=\.?([^;]+)/i.exec(c)?.[1]?.trim().toLowerCase() ?? at.hostname, pair: c.split(";")[0]! });
    const next = res.headers.get("location");
    if (res.status < 300 || res.status > 399 || next === null || i === 15) return { res, at };
    at = new URL(next, at);
  }
}
const short = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 160);

for (const c of chosen) {
  const said: Record<string, unknown> = {};
  try {
    const login = await startMcpOAuthLogin({ serverUrl: c.address, store: createMemoryMcpOAuthStore(), clientMetadataUrl: c.registers === true ? "" : MOSS_MCP_CLIENT_METADATA_URL });
    try {
      said.begins = true;
      said.page = login.authorizeOrigin;
      const { res, at } = await follow(login.authUrl), text = await res.text();
      const why = /"errorCode":"([a-z_]+)"/.exec(text)?.[1];
      const words = short(text.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " "));
      Object.assign(said, { status: res.status, ends: `${at.host}${at.pathname}`, title: short(/<title[^>]*>([^<]*)/i.exec(text)?.[1] ?? ""), words, refused: at.searchParams.get("error") ?? why });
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
