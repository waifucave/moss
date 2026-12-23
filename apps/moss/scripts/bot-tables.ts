// What the pictures `bot-tables-*` and `bot-sessions-*` show (MOSS_RENDER_SCENES=bot-tables): a bot's answers with a table of 2, 4
// and 7 columns, long words, 30 rows, one still being written and a card's own; the block that points to coding sessions; and code with short
// and with long lines, in a list's steps, and a heading with links.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const row = (...cells: (string | number)[]): string => `| ${cells.join(" | ")} |`;
const table = (heads: string[], ...rows: (string | number)[][]): string => [row(...heads), row(...heads.map(() => "---")), ...rows.map((r) => row(...r))].join("\n");
const STOPS = ["Lisbon", "Coimbra", "Porto", "Braga", "Faro", "Évora", "Aveiro", "Viseu", "Guarda", "Beja"];
export const SEVEN = table(["Train", "Leaves", "Arrives", "Changes", "Seats left", "Class", "Price"],
  ["Alfa 121", "8:05", "11:10", 0, 42, "Comfort", "€34.20"], ["Intercity 523", "9:35", "12:55", 0, 8, "Second", "€25.40"],
  ["Regional 4401", "10:12", "15:48", 2, 120, "Second", "€16.90"], ["Alfa 125", "12:05", "15:08", 0, 3, "Comfort", "€36.10"]);
const block = (part: unknown): string => ["```moss-bot", JSON.stringify(part), "```"].join("\n");

export const ANSWERS: Record<string, { bot: string; asks: string; says: string }> = {
  two: { bot: "maple", asks: "What does each plan cost?", says: `Two of them fit what you need.\n\nPer month:\n\n${table(["Plan", "Price"], ["Starter", "€9"], ["Family", "€14.50"], ["Studio", "€120"])}\n\nI'd take Family.` },
  four: { bot: "brook", asks: "How do the three new models compare?", says: `Here are their results side by side.\n\n${table(["Model", "Coding", "Reasoning", "Price"], ["Ember 2", "82.4%", "91%", "$3"], ["**Sol Large**", "79.1%", "93.5%", "$12.50"], ["Astra Mini", "64%", "78.2%", "$0.40"])}\n\nSol reasons best, Ember is the better deal for code.` },
  seven: { bot: "fern", asks: "Which trains go to Porto on Friday?", says: `All of these run on Friday.\n\n${SEVEN}\n\nThe one at 8:05 is there before lunch.` },
  words: { bot: "cobalt", asks: "What changed in the three packages?", says: `The short version:\n\n${table(["Package", "What changed", "Where to read it"], ["`internationalisation-tools`", "Dates and numbers follow the language of the page, and a missing translation shows the English words **instead of its key**.", "[Release notes](https://example.org/notes)"], ["Accessibility", "Every control says its name.", "The guide, chapter 4"], ["Build", "Donaudampfschifffahrtsgesellschaft is wrapped whole.", "`docs/build.md`"])}` },
  thirty: { bot: "onyx", asks: "List every stop with its times", says: `Here is the whole list.\n\n${table(["Stop", "Leaves", "Platform", "Note"], ...Array.from({ length: 30 }, (_, i) => [`${i + 1}. ${STOPS[i % 10]!}`, `${6 + Math.floor(i / 2)}:${i % 2 ? "35" : "05"}`, 1 + i * 7 % 12, i % 4 === 0 ? "Bikes allowed" : ""]))}\n\nThat's all of them.` },
  writing: { bot: "kite", asks: "Which trains go to Porto on Friday?", says: `All of these run on Friday.\n\n${SEVEN.slice(0, SEVEN.indexOf("| 10:12"))}` },
  card: { bot: "juniper", asks: "Show the prices in a card", says: `Here they are.\n\n\`\`\`openui-lang\nroot = Card([title, prices])\ntitle = CardHeader("Rooms", "Two nights")\nprices = Table(["Room", "Nights", "Total"], [["Garden", 2, 320], ["Sea view", 2, 380], ["Attic", 2, 95.5]])\n\`\`\`` },
};
export const SESSIONS: Record<string, { bot: string; asks: string; says: string }> = {
  one: { bot: "sage", asks: "Where is the agent with the pasta poem?", says: `Here it is:\n\n${block({ type: "session", id: "agent_1", title: "OpenCode pasta poem" })}` },
  three: { bot: "basil", asks: "What are the agents doing?", says: `Three are open for you.\n\n${block({ type: "session", id: "agent_2", title: "Settings page", more: [{ id: "agent_3", title: "Site copy" }, { id: "agent_4", title: "Dashboard" }] })}\n\nThe settings one needs an answer from you.` },
  gone: { bot: "clove", asks: "Open last week's session", says: `It was this one:\n\n${block({ type: "session", id: "agent_9", title: "Release notes for October" })}` },
};
const fence = (language: string, ...lines: string[]): string => ["```" + language, ...lines, "```"].join("\n");
export const CODES: Record<string, { bot: string; asks: string; says: string }> = {
  short: { bot: "hazel", asks: "What's the JSON you used for that?", says: `It's this one:\n\n${fence("json", "{", '  "question": "Which theme?",', '  "many": false,', '  "options": [', '    "Plain",', '    "Soft pastel",', '    "Classic"', "  ]", "}")}\n\nSame picker as before.` },
  long: { bot: "linden", asks: "How do I call it from the site?", says: `Put this in \`prices.ts\`:\n\n${fence("ts", "// The prices of one city, newest first.", 'import { client } from "./client";', "", "export async function prices(city: string, days = 7) {", "  const rows = await client.get<Price[]>(`/v1/cities/${encodeURIComponent(city)}/prices?days=${days}&order=newest`);", '  if (rows.length === 0) throw new Error("No prices for " + city);', "  return rows.sort((a, b) => b.at - a.at);", "}")}\n\nIt throws when a city has none, so catch that on the page.` },
  steps: { bot: "rowan", asks: "How do I start the site here?", says: `Three steps:\n\n1. Get the packages:\n\n   \`\`\`sh\n   bun install\n   \`\`\`\n\n2. Start it:\n\n   \`\`\`sh\n   PORT=4000 bun run dev --open\n   \`\`\`\n\n3. Open the page it names.` },
  links: { bot: "olive", asks: "What does the extra usage cost?", says: `## Extra paid usage\n\n- Default: 50 credits a minute\n- Fastest: 500 credits a minute\n\nBoth are on [their price page](https://example.org/prices), which I read today.\n\n${table(["Plan", "A week", "Read more"], ["Pro", "5 h", "[Pro plan](https://example.org/pro)"], ["Business", "10 h", "[Business plan](https://example.org/business)"])}` },
};

const NOW = Date.now();
export const sessions = [
  ["agent_1", "OpenCode pasta poem", "opencode", "idle", "Beta"], ["agent_2", "Move the settings page to the new form and take its old address along", "claude-code", "prompting", "Studio", { cards: 0, questions: 1 }],
  ["agent_3", "Site copy, second round", "codex", "prompting", "Studio"], ["agent_4", "Dashboard", "moss-code", "idle", "Beta"],
].map(([id, title, backend, status, computer, needsYou]) => ({ id, kind: "coding", title, backend, status, computer, startedAt: NOW, updatedAt: NOW, ...(needsYou ? { needsYou } : {}) }));

/** The agents' own marks, as the engine serves them from their plugins. */
export function backends(repo: string): unknown[] {
  const plugins = join(repo, "plugins/moss/plugins");
  const icon = (dir: string, file: unknown) => typeof file === "string" && existsSync(join(dir, file))
    ? { mediaType: file.endsWith(".png") ? "image/png" : "image/svg+xml", data: readFileSync(join(dir, file)).toString("base64") } : undefined;
  const shipped = readdirSync(plugins).filter((name) => name.startsWith("agent-") && existsSync(join(plugins, name, "moss.json"))).flatMap((name) => {
    const dir = join(plugins, name), entry = (JSON.parse(readFileSync(join(dir, "moss.json"), "utf8")) as { contributes?: { agentBackends?: Record<string, unknown>[] } }).contributes?.agentBackends ?? [];
    return entry.map((b) => ({ id: b.id, name: b.name, icon: icon(dir, b.icon), iconDark: icon(dir, b.iconDark), color: b.color, color2: b.color2 }));
  });
  const own = join(repo, "assets/brand/moss-code/mark");
  return [...shipped, { id: "moss-code", name: "MOSS Code", icon: icon(own, "shards-mark-on-light.svg"), iconDark: icon(own, "shards-mark-on-dark.svg"), color: "#E5A72E" }];
}
