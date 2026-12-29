// Every card the engine raises, and how any screen draws it (`Card.say`; protocol `card-readable.ts`). `engine-cards.json` holds real
// cards, made by the engine's own requesters through the real broker, beside cards made of things no build has heard of; for each, the
// fields as they must be drawn, with their headings. The two phones' own tests read the same file (`CardDrawingTests.swift`,
// `CardDrawingTest.kt`) and must draw every card in it whole, with every answer a button. So a new kind of card, field or shape fails
// here until it is in the file, and once in the file it is held against both phones.
//
// To bring the file up to date: MOSS_UPDATE_CARDS=1 scripts/pinned-bun test test/approvals/card-drawing.test.ts (from packages/core).
import { partCard } from "../../src/plugin-host/part-connect";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CARD_FIELD_NAMES, Card, OkCheckboxId, SealedValue, ChangeSubject, drawnFields, fieldLabel, readableInput, type ReadableValue } from "@waifucave/moss-protocol";
import { MossApprovalBroker, type MossApprovalRequest } from "../../src/approvals/broker";
import { AGENT_START_KEY, botApprovalCheck, type AgentStartModel } from "../../src/approvals/bot-check";
import { editCard } from "../../src/bots/edit-bot";
import { personsBrowserCard } from "../../src/browser/service";
import { callCardRenderer } from "../../src/computers/call-cards";
import { reviewFolderCard } from "../../src/computers/rpc";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { MemorySecretStore } from "../../src/contracts/fakes/secret-store";
import { ACCOUNT_DELETE_CARD } from "../../src/deletion/account-rpc";
import { deletionCard } from "../../src/deletion/person";
import { connectorSignInCard } from "../../src/approvals/connector-sign-in-card";
import { linkCard } from "../../src/runtime-sdk/turn-loop/connector-tasks";
import { noInternetCard } from "../../src/local-model/card";
import { retentionCard } from "../../src/model-retention";
import { markFresh } from "../../src/migration/old-home/choice";
import { runOldHomeOffer } from "../../src/migration/old-home/offer";
import { underWish, wantedBy, withWish, type Wish } from "../../src/approvals/wanted-by";
import { phoneIndexCard, pluginRegistryMethods } from "../../src/plugin-host/registry-methods";
import type { OkCardBroker } from "../../src/registry/ok-cards";
import { openPluginRegistry } from "../../src/registry/open";
import { changeSaid, confirmChange } from "../../src/settings-list/bot-tools";
import { ACTION_ASKS } from "../../src/settings-list/change-words";
import { verbs } from "../../src/approvals/verbs";
import { nameInLine } from "../../src/approvals/title-name";
import { OWN_BROWSER_WORDS } from "../../src/sessions/grants";

const FILE = join(import.meta.dir, "engine-cards.json");
const SRC = join(import.meta.dir, "../../src");
const UPDATE = process.env.MOSS_UPDATE_CARDS === "1";

type AnyCard = Record<string, unknown> & { kind: string; change?: string; fields: Record<string, { type?: string; language?: string }>; options: { id: string; kind: string }[]; say?: { labels?: Record<string, string> } };
interface Entry { site: string; card: AnyCard; drawn: { name: string; label: string; value: ReadableValue }[] }
interface File_ { engine: Entry[]; invented: Entry[] }

/** A card as the file keeps it: what differs from run to run made the same. */
function still(raw: AnyCard, n: number, kind: string): AnyCard {
  // A run's own temporary folder and date never reach the file, nor the name MOSS had before (the card that offers to bring that app's data over).
  const card = JSON.parse(JSON.stringify(raw).replaceAll(realpathSync(tmpdir()), "/tmp").replaceAll(tmpdir(), "/tmp").replace(/(?:\/private)?\/(?:var\/folders|tmp)\/[^"\\ ]*?(?:moss-test|lane-c-shell|cards)-[^"\\/ ]+(?:\/(?:moss-test|lane-c-shell)-[^"\\/ ]+)*/g, "/tmp/run").replace(/lane-c-shell-\w+/g, "run").replace(/\b20\d\d-\d\d-\d\d\b/g, "2026-01-01").replace(new RegExp("Clo" + "ver", "g"), "an earlier app")) as AnyCard;
  // (A test's short-hand box ids aren't ids the protocol takes: the same boxes under ids it does.)
  const children = (card.children as { id: string }[] | undefined)?.map((c, i) => (OkCheckboxId.safeParse(c.id).success ? c : { ...c, id: `pack-${i + 1}` }));
  return { ...card, ...(children === undefined ? {} : { children }), id: `card_${kind}${String(n).padStart(4, "0")}`, issuedAt: 1_000, ...(typeof card.expiresAt === "number" ? { expiresAt: 601_000 } : {}), hash: "0".repeat(64) };
}
const drawnOf = (card: AnyCard) => drawnFields(card).map(({ name, value }) => ({ name, label: fieldLabel(name, card.say?.labels), value: value.type === "picture" ? value : readableInput(value) }));
const entry = (site: string, card: AnyCard): Entry => ({ site, card, drawn: drawnOf(card) });
/** What makes two cards the same to a screen: the kind, each field's shape and each answer's kind. */
const shapeOf = (site: string, c: AnyCard): string => JSON.stringify([site, c.kind, c.change ?? null, Object.entries(c.fields).map(([k, v]) => [k, v.type, v.language ?? null]).sort(), c.options.map((o) => o.kind), Object.keys(c.say?.labels ?? {}).sort()]);

/** A request raised on a broker of its own, its card. */
function raised(req: Omit<MossApprovalRequest, "origin"> & { origin?: MossApprovalRequest["origin"] }): AnyCard {
  const b = new MossApprovalBroker({ clock: new FakeClock(), levels: () => req.level ?? "ask-risky" });
  b.setBotNames((id) => (id === "cook" ? "Cook" : undefined));
  return b.get(b.raiseHeld({ origin: "user", ...req } as MossApprovalRequest, () => {})!)!.card as unknown as AnyCard;
}
/** The card a bot's call raises, through the real approval check. */
async function called(tool: string, input: Record<string, unknown>, opts: Parameters<typeof botApprovalCheck>[1] = {}, over: Partial<MossApprovalRequest> = {}): Promise<AnyCard> {
  let req: MossApprovalRequest | undefined;
  const check = botApprovalCheck({ request: async (r) => { req = r as MossApprovalRequest; return { allowed: false, by: "card" }; } }, opts);
  await check({ kind: "bot", botId: "cook", sessionId: "s_cook", computer: "Beta", level: "ask-risky", paths: { scratch: "/tmp/cook" }, caller: {} } as never, () => "user")(tool, input, { signal: new AbortController().signal, toolUseID: "t1" } as never);
  return raised({ ...req!, ...over });
}
export const startCard = (backend: string, name?: string, model?: AgentStartModel): Promise<AnyCard> => called("Agent", {}, {
  hostTools: () => ["Agent"],
  agentStart: async () => ({ kind: "card", backend, ...(name === undefined ? {} : { name }), ...(model === undefined ? {} : { model }), text: "Write a short, fun file called hello_kitchen.md in the current folder containing a 5-line poem about cooking pasta, then reply with one sentence confirming it's done and which model you are." }),
});

/** What the real install door asks for a connector at this address. */
async function okCard(value: string, wish?: Wish): Promise<MossApprovalRequest> {
  const home = mkdtempSync(join(tmpdir(), "cards-ok-"));
  const asked = Promise.withResolvers<MossApprovalRequest>();
  const opened = await openPluginRegistry({ mossHome: home, os: "macos", secrets: new MemorySecretStore(), settleMs: 50, broker: {
    get: () => undefined, request: (r, o) => { asked.resolve(r as MossApprovalRequest); o?.onCard?.("card_ok"); return new Promise(() => {}); },
  } as OkCardBroker as never });
  try {
    const install = pluginRegistryMethods({ opened, host: { restart: async () => {} }, home })["plugin.install"]!;
    await underWish(wish, () => install({ source: { from: "wrap", kind: "mcp-url", value } }, { caller: { kind: "user", client: "app" }, role: "app" } as never));
    return await asked.promise;
  } finally { opened.close(); rmSync(home, { recursive: true, force: true }); }
}

/** The cards no collected test raises on a broker, each from its own builder, or (last) from the words in its source. */
async function direct(): Promise<{ site: string; card: AnyCard }[]> {
  const out: { site: string; card: AnyCard }[] = [];
  const add = (site: string, card: AnyCard) => void out.push({ site, card });
  add("plugin-host/registry-methods.ts", raised(phoneIndexCard("https://example.org/plugins.json")));
  add("computers/rpc.ts", raised(reviewFolderCard("D:\\Work\\Spring")));
  add("approvals/bot-check.ts", await startCard("opencode", "OpenCode"));
  add("approvals/bot-check.ts", await startCard("someones-agent"));
  add("approvals/bot-check.ts", await startCard("moss-code", undefined, { id: "acme/nova-ember-2", key: { provider: "acme", name: "Acme" } }));
  add("approvals/bot-check.ts", await startCard("moss-code", undefined, { id: "acme/nova-ember-2", key: { provider: "acme" } }));
  add("approvals/bot-check.ts", await called("Bash", { command: "git status" }));
  add("approvals/bot-check.ts", await called("Bash", { command: "rm -rf build", description: "Delete the old build folder" }));
  add("approvals/bot-check.ts", await called("Edit", { file_path: "/tmp/cook/a.md", old_string: "one", new_string: "two" }));
  // The same edit where no answer is kept (a place that asks each time): allow or not, and nothing about "always".
  add("approvals/bot-check.ts", await called("Edit", { file_path: "/tmp/cook/a.md", old_string: "one", new_string: "two" }, {}, { ruleKey: undefined }));
  add("approvals/bot-check.ts", await called("mcp__notes__add", { title: "Pasta", tags: ["food", "fast"], when: { day: 3, repeat: true } }));
  add("approvals/bot-check.ts", await called("mcp__browser__Browser", { action: "click", ref: "e1" }, { bundledTool: () => "browser" as never, toolPlugin: () => "browser", browserHost: async () => "example.com" }));
  add("bots/edit-bot.ts", raised({ bot: "cook", session: "s_cook", computers: [], effect: "other", ...editCard({
    editor: "cook", target: { id: "luna", name: "Luna" }, byRule: true, instructions: "You are Moon, Ada's night owl.\n\nYou answer briefly and you like tea.",
    lines: [{ label: "Name", was: "Luna", now: "Moon" }, { label: "Shape", was: "drop", now: "dome" }, { label: "Colour", was: "coral", now: "violet" }],
  }) }));
  // A bot's own instructions with a look another bot wanted: the settings' card, with the instructions on it.
  add("bots/edit-bot.ts", raised(wantedBy({ bot: "cook", session: "s_cook", computers: [], effect: "other", ...editCard({
    editor: "cook", target: { id: "cook", name: "Cook" }, byRule: false, instructions: "You are Cook.", lines: [{ label: "Colour", was: "gold", now: "sky" }],
  }) }, "The bot Luna")));
  add("browser/service.ts", raised({ kind: "confirm", session: "s_cook", bot: "cook", ...personsBrowserCard("Beta"), words: OWN_BROWSER_WORDS }));
  add("deletion/person.ts", raised(deletionCard(ACCOUNT_DELETE_CARD)));
  add("local-model/card.ts", raised(noInternetCard("s_cook", "cook", "LFM3-VL 2B")));
  add("approvals/connector-sign-in-card.ts", raised(connectorSignInCard({ session: "s_cook", bot: "cook", name: "Notes", site: "mcp.notes.example" })));
  add("runtime-sdk/turn-loop/connector-tasks.ts", raised(linkCard({ id: "s_cook", bot: "cook" }, "Video studio", new URL("https://studio.example/confirm"), "Confirm the size there")));
  add("model-retention.ts", raised(retentionCard("s_cook", "cook", "Claude Opus 5.6", "Claude Opus 5.5")));
  for (const change of ["session-delete", "bot-delete", "home-erase"] as const) add("deletion/person.ts", raised(deletionCard({ change, title: "Delete this for good?", yes: "Delete", what: "It can't be brought back.", asks: "Delete a session?", does: "delete Cook for good. It can't be undone", rows: [{ label: "Name", value: "Cook" }] })));
  await confirmChange({ request: async (r: MossApprovalRequest) => { add("settings-list/bot-tools.ts", raised(r)); return false; }, origin: () => "user", session: "s_cook", bot: "cook", granted: () => true } as never, "Change this setting?", { Setting: "Theme", "New value": "Dark" });
  // The same in a turn another bot started, and two of the engine's own cards raised for it: each says who wanted it.
  await confirmChange({ request: async (r: MossApprovalRequest) => { add("settings-list/bot-tools.ts", raised(r)); return false; }, origin: () => "bot", started: () => ({ from: "bot", bot: "luna", session: "s_luna", text: "" }), nameOf: () => "Luna", session: "s_cook", bot: "cook", granted: () => true } as never, "Change this setting?", { Environment: "Beta", Setting: "Appearance", Now: "Match the system", To: "Dark" });
  const wished = (r: MossApprovalRequest) => raised(underWish("The bot Luna", () => withWish(r as never)) as MossApprovalRequest);
  add("deletion/person.ts", wished(deletionCard({ change: "bot-delete", title: "Delete this bot?", yes: "Delete", asks: "Delete a bot?", does: "delete Fern for good. It can't be undone", what: "This deletes the bot from this environment for good. It can't be undone. Archive keeps it instead.", rows: [{ label: "The bot", value: "Fern" }, { label: "Its id", value: "fern" }] }) as MossApprovalRequest));
  // A connector an agent proposed, as its install raises it.
  add("registry/ok-cards.ts", raised(await okCard("https://mcp.linear.app/mcp", { by: "The session Fix the login", why: "To read the issue you named" })));
  add("registry/ok-cards.ts", raised(await okCard("https://mcp.linear.app/mcp")));
  add("registry/ok-cards.ts", raised(await okCard("https://mcp.tracker.example/mcp", { by: "The session Fix the login", why: "To read the issue you named", about: ["MOSS hasn't checked this one. The official MCP registry lists it, published by the domain tracker.example."] })));
  // The person's own apps on a Mac, one a bot proposed.
  add("plugin-host/part-connect.ts", raised(partCard("moss/mac-calendar", "Beta", { by: "The bot Cook", why: "To find an evening when you are free.", session: "s_cook", bot: "cook" })));
  add("plugin-host/part-connect.ts", raised(partCard("moss/mac-message-history", "Beta", undefined)));
  const old = mkdtempSync(join(tmpdir(), "cards-old-")), fresh = mkdtempSync(join(tmpdir(), "cards-new-"));
  mkdirSync(join(old, "bots"));
  markFresh(fresh, 1);
  for (const alive of [false, true]) await runOldHomeOffer({ home: fresh, oldHome: old, alive: async () => ({ alive }), log: () => {}, broker: { request: async (r: MossApprovalRequest) => { add("migration/old-home/offer.ts", raised(r)); return { allowed: false, by: "cancelled" }; } } } as never);
  // A file saved from a phone on another environment, its text on the card: one that is plain, and one with a character written as a code.
  for (const written of ["Draft. Ready", "確認お願いします\u200B"]) {
    const card = callCardRenderer((t) => new Bun.CryptoHasher("sha256").update(t).digest("hex"))({ computer: "Studio", method: "tree.write", params: { path: "home/Studio/notes.md", data: { encoding: "base64", data: Buffer.from(written).toString("base64") } } })!;
    add("computers/ask-user.ts", raised({ kind: card.kind, computers: ["Studio"], effect: "edit", fields: card.fields, boundCard: card as MossApprovalRequest["boundCard"] }));
  }
  // The builders below sit inside a method; the source check in this file holds their fields to these.
  const change = (site: string, change: ChangeSubject, fields: MossApprovalRequest["fields"], over: Partial<MossApprovalRequest> = {}) => add(site, raised({ kind: "change", change, computers: [], effect: "other", fields, ...over }));
  const text = (t: string) => ({ type: "text" as const, text: t });
  change("bots/provider-consent.ts", "bot-provider", { title: text("Let this bot use a provider its plugin chose?"), what: text("This bot's plugin, not you, chose a model whose provider uses your stored key."), reason: text("You can choose the model yourself in the bot's settings instead: then nothing asks."), source: { type: "code", code: "cook" }, host: { type: "code", code: "fireworks" }, command: { type: "code", code: "fireworks/kimi-k3" } }, { bot: "cook", words: { title: "Use your key?", does: "use the model its plugin chose, with your key", labels: { source: "Bot", host: "Provider", command: "Model" } } });
  const rows = { type: "rows" as const, rows: [{ label: "Plugin", value: "Notes", name: true as const }] };
  change("plugin-host/api/settings.ts", "plugin-setting-host", { title: text("Change where this plugin sends its requests?"), source: rows, detail: { type: "list", items: ["a.example → b.example"] } }, { options: verbs("Change"), words: { title: "Change where it sends?", does: "send Notes's requests to another address", acts: ["detail"] } });
  change("runtime-sdk/plugin-auth.ts", "plugin-sign-out", { title: text("Sign out of this plugin?"), source: rows, detail: { type: "list", items: ["Its saved sign-in on this environment is deleted."] } }, { options: verbs("Sign out"), words: { title: "Sign out of a plugin?", does: "sign out of Notes here and delete its saved sign-in" } });
  change("plugin-host/registry-methods.ts", "plugin-update", { title: text("Update this plugin?"), what: text("A newer version of this plugin is on npm."), source: rows, detail: { type: "list", items: ["Its new code runs on the OK you gave before."] } }, { options: verbs("Update", "Not now"), words: { title: "Update a plugin?", does: "update Notes to 1.4.0" } });
  change("plugin-host/registry-methods.ts", "plugin-index-remove", { title: text("Remove this index?"), detail: { type: "list", items: ["example.org/index"] } }, { options: verbs("Remove", "Keep"), words: { title: "Remove a plugin index?", does: "remove this index. The plugins from it get no more updates", acts: ["detail"] } });
  add("settings-list/secrets-tool.ts", raised({ kind: "tool", bot: "cook", session: "s_cook", computers: ["Beta"], effect: "fetch", fields: { title: text("Send a saved secret to this address?"), detail: { type: "rows", rows: [{ label: "Secret", value: "mail" }] }, command: { type: "code", code: "https://example.com/in" } }, words: { act: "send a saved secret to a web address", said: ["title"], labels: { detail: "Which secret", command: "Address" }, title: "Send a saved secret?", does: "send your secret mail to this address" }, options: verbs("Send", "Don't send") }));
  return out;
}

/** The tests whose requests are collected as they run (`collect-cards.ts`). */
const COLLECTED = [
  "src/agents/tests/adapter-card.test.ts", "src/bots/tests/deferred-commands.test.ts", "src/bots/tests/records-service.test.ts",
  "src/devices/tests/main-methods.test.ts", "src/devices/tests/peer-program-keys.test.ts", "src/devices/tests/program-key-card.test.ts",
  "src/links/tests/group.test.ts", "src/registry/tests/ok-cards.test.ts", "src/plugin-host/tests/registry-methods.test.ts",
  "src/plugin-host/tests/layer-confirm-install.test.ts", "src/surfaces/tests/answers.test.ts", "src/surfaces/tests/key-loss.test.ts",
  "test/approvals/answer-key-rotation.test.ts", "test/approvals/app-access.test.ts", "test/approvals/ask-less.test.ts", "test/approvals/browser-classing.test.ts",
  "test/approvals/cloud-cards.test.ts", "test/approvals/edit-folder-offer.test.ts", "test/approvals/outside-sandbox.test.ts",
  "test/approvals/own-cards.test.ts", "test/approvals/shell-access.test.ts", "test/computers/ask-user.test.ts", "test/computers/node-parts.test.ts",
];
async function collected(): Promise<{ site: string; card: AnyCard }[]> {
  const out = join(mkdtempSync(join(tmpdir(), "cards-")), "cards.jsonl");
  const p = Bun.spawn([process.execPath, "test", "--preload", "./test/approvals/collect-cards.ts", ...COLLECTED], { cwd: join(import.meta.dir, "../.."), env: { ...process.env, MOSS_CARD_COLLECT: out }, stdout: "ignore", stderr: "ignore" });
  await p.exited; // those tests' own results are their own runs'
  return existsSync(out) ? readFileSync(out, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { site: string; card: AnyCard }) : [];
}

/** Cards made of what no build has heard of. */
function invented(): AnyCard[] {
  const base = (over: Record<string, unknown>): AnyCard => ({ id: "card_x", kind: "moon-landing", computer: "Beta", origin: "bot", bot: "cook", issuedAt: 1, expiresAt: null, hash: "0", options: [{ id: "yes", kind: "approve", label: "Land" }, { id: "later", kind: "postpone", label: "Next week" }, { id: "no", kind: "deny", label: "Not now" }], fields: {}, ...over }) as unknown as AnyCard;
  // One pixel, a PNG.
  const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==";
  const every = (type: string) => Object.fromEntries(CARD_FIELD_NAMES.map((n) => [n, SAMPLES[type]!]));
  return [
    base({
      say: { ask: "Cook wants to land on the moon", labels: { fuel: "Fuel left", crew: "Who comes along" }, always: "Always: Cook may land on the moon", said: [] },
      fields: {
        title: { type: "text", text: "Land on the moon?" }, fuel: { type: "gauge", percent: 41, reserve: false, tanks: { left: 12.5, right: null } },
        crew: { type: "people", people: [{ name: "Ada", role: "pilot" }, { name: "Lin", role: "cook" }] }, view: { type: "picture", mime: "image/png", data: PIXEL },
        stops: ["Orbit", "Crater"], landing_speed: 3, "note-to-self": "Bring pasta.", nothing: null, empty: {},
      },
      weather: { sky: "clear", wind: [1, 2] },
    }),
    // No words from the engine at all, not even a title: a heading of the phone's own, the fields by their names.
    base({ kind: "x", bot: undefined, fields: { someThing: { type: "chart", x: [1, 2, 3] } }, options: [{ id: "go-ahead", kind: "approve" }, { id: "no", kind: "deny", label: { fr: "Non", en: "No" }, cost: { amount: 3, unit: "euro" } }] }),
    // A shape this build knows, carrying more than it knows: the more is on screen too.
    base({ fields: { title: { type: "text", text: "Send this?", tone: "urgent" }, what: { type: "rows", rows: [{ label: "To", value: "Lin", verified: false }] }, command: { type: "code", code: "ls", language: "sh", runAs: "admin" } } }),
    // Boxes that read the same are told apart by their ids.
    base({ kind: "plugin-ok", fields: { title: { type: "text", text: "Turn on?" } }, options: [{ id: "approve", kind: "approve", label: "Allow" }, { id: "deny", kind: "deny", label: "Deny" }], children: [{ id: "pack-a", label: "Mail", checked: true }, { id: "pack-b", label: "Mail", checked: false, reads: "your inbox" }] }),
    // Every field the protocol names, in every shape it has.
    ...Object.keys(SAMPLES).map((type) => base({ kind: "tool", fields: every(type) })),
  ];
}
const SAMPLES: Record<string, Record<string, unknown>> = {
  text: { type: "text", text: "Some words" }, code: { type: "code", code: "ls -la\n./run", language: "sh" },
  list: { type: "list", items: ["one", "two"] }, rows: { type: "rows", rows: [{ label: "Name", value: "Cook", name: true }, { label: "Size", value: "12 KB" }] },
};

const file = (): File_ => JSON.parse(readFileSync(FILE, "utf8")) as File_;

describe("the engine's cards, as every screen draws them", () => {
  test("a sample of every shape a sealed value has", () => {
    expect(Object.keys(SAMPLES).sort()).toEqual(SealedValue.options.map((o) => o.shape.type.value as string).sort());
  });

  test("the file holds every card the engine's requesters raise", async () => {
    const own = await direct(), more = await collected();
    expect(more.length).toBeGreaterThan(20);
    if (UPDATE) {
      const seen = new Set<string>();
      const engine = [...own, ...more].filter((e) => { const s = shapeOf(e.site, e.card); return !e.site.includes("/tests/") && !seen.has(s) && seen.add(s); }).sort((a, b) => (shapeOf(a.site, a.card) < shapeOf(b.site, b.card) ? -1 : 1));
      writeFileSync(FILE, `${JSON.stringify({ engine: engine.map((e, n) => entry(e.site, still(e.card, n, "engine"))), invented: invented().map((c, n) => entry("invented", still(c, n, "invented"))) } satisfies File_, null, 1)}\n`);
    }
    const known = new Set(file().engine.map((e) => shapeOf(e.site, e.card)));
    const missing = [...own, ...more].filter((e) => !e.site.includes("/tests/")).map((e) => shapeOf(e.site, e.card)).filter((s) => !known.has(s));
    expect(missing).toEqual([]);
  }, 180_000);

  test("the invented cards and every drawing are up to date", () => {
    const f = file();
    expect(f.invented).toEqual(JSON.parse(JSON.stringify(invented().map((c, n) => entry("invented", still(c, n, "invented"))))) as Entry[]);
    for (const e of f.engine) expect(e.drawn).toEqual(JSON.parse(JSON.stringify(drawnOf(e.card))) as Entry["drawn"]);
  });

  test("every source file that builds a card has one in the file", () => {
    const sites = new Set(file().engine.map((e) => e.site));
    // Helpers and openers: the card is another file's, collected as this one's or that one's.
    const elsewhere: Record<string, string> = {
      "agents/manager.ts": "agents/manager.ts", "computers/call-cards.ts": "computers/ask-user.ts", "links/group.ts": "devices/rpc.ts", "links/relay.ts": "devices/rpc.ts",
      "plugin-host/registry-methods.ts": "plugin-host/registry-methods.ts", "approvals/browser-attach-gate.ts": "approvals/bot-check.ts", "daemon.ts": "approvals/bot-check.ts",
      "tree/here-judge.ts": "approvals/bot-check.ts", "approvals/broker.ts": "approvals/bot-check.ts",
    };
    const files = (readdirSync(SRC, { recursive: true }) as string[]).map((p) => p.replaceAll("\\", "/")).filter((p) => p.endsWith(".ts") && p !== "cowork/repository.ts" /* a workspace's title */ && !/(^|\/)tests?\/|\.test\.ts$|^contracts\//.test(p));
    const builders = files.filter((p) => /\btitle(:|\s*=)\s*(\{\s*type:\s*"text"|text\(|title\()/.test(readFileSync(join(SRC, p), "utf8")));
    expect(builders.length).toBeGreaterThan(15);
    expect(builders.filter((p) => !sites.has(elsewhere[p] ?? p))).toEqual([]);
  });

  test("every card of the engine is described in words, holds to the protocol, and keeps its answers", () => {
    for (const { card } of file().engine) {
      expect(Card.safeParse(card).error?.issues ?? []).toEqual([]);
      if (card.binds !== undefined) { expect(card.say).toBeUndefined(); continue; }
      const say = (card as unknown as Card).say!;
      expect(say.ask).not.toBe("");
      expect(Object.keys(say.labels).sort()).toEqual(Object.keys(card.fields).sort());
      // One line for "always": the saved rule's, or on a card about an app how far that answer reaches.
      expect(say.always !== undefined).toBe(((card as { access?: string }).access !== undefined && (card as { kind?: string }).kind !== "plugin-ok") || (card.options.some((o) => (o as { remember?: string }).remember === "always") && card.fields.rule !== undefined));
      // No sentence speaks the machine's language.
      expect(`${say.ask} ${say.always ?? ""}`).not.toMatch(/\bkind\b|\btarget\b|agent-start:|builtin:|undefined|\[object/);
    }
  });
});

describe("a card in two lines: a short question, and who wants what", () => {
  test("every card the engine raises says it so, and what runs, is written or is sent stands under it", () => {
    for (const { site, card } of file().engine) {
      if (card.binds !== undefined) continue;
      const { title, line, acts } = (card as unknown as Card).say!;
      // A card with one answer asks nothing: it tells.
      if (card.options.length > 1) expect([site, title]).toEqual([site, expect.stringMatching(/^\p{Lu}[^?]*\?$/u)]);
      const words = title!.split(" ").length;
      expect([site, title, words >= 2 && words <= 6]).toEqual([site, title, true]);
      expect(line).toMatch(/^\p{L}.*[.]$/su);
      // No path, no address of a page, no fine print and nothing "below" in either.
      expect(`${title} ${line}`).not.toMatch(/(^|\s)[~.]?\/|:\/\/|named below|\n|undefined|\[object/);
      expect(title).not.toBe("Allow this?");
      for (const n of ["command", "paths", "host"]) if (card.fields[n] !== undefined) expect([site, acts!.includes(n)]).toEqual([site, true]);
      expect(acts!.filter((n) => card.fields[n] === undefined)).toEqual([]);
    }
  });
  test("a command says what the bot says it is for, and that these are its words; the command stands under it", async () => {
    const say = async (tool: string, input: Record<string, unknown>) => (await called(tool, input) as unknown as Card).say!;
    expect(await say("Bash", { command: "rm -rf build", description: "Delete the old build folder." })).toMatchObject({
      title: "Run a command?", line: "Cook wants to delete the old build folder.", acts: ["command"], words: "Cook wrote the reason above.", ask: "Cook wants to run a command on Beta",
    });
    // None, or one that isn't what is done, that holds a path, a key or more than one sentence, or is long: the engine's own sentence.
    for (const description of [undefined, 7, "", "The build folder", "Cleaning up", "Delete ~/Documents/build", "Open https://example.com", "Delete it. It is safe", "Send token=abc123", "Clean\u202Eup", `Delete ${"x".repeat(200)}`]) {
      const s = await say("Bash", { command: "rm -rf build", ...(description === undefined ? {} : { description }) });
      expect([description, s.line, s.words, s.acts]).toEqual([description, "Cook wants to run this command on Beta.", undefined, ["command"]]);
    }
    expect((await say("Bash", { command: "ssh studio", description: "SSH into Studio" })).line).toBe("Cook wants to SSH into Studio.");
  });
  test("a plugin's tool by its name in words, and what it is given in view; a name that isn't plain stays a field", async () => {
    const say = async (tool: string, opts = {}) => (await called(tool, { title: "Pasta" }, opts) as unknown as Card).say!;
    expect(await say("mcp__notes__add_note")).toMatchObject({ title: "Use a tool?", line: "Cook wants to use add note from notes on Beta.", acts: ["detail"] });
    expect(await say("mcp__notes__add_note", { toolPlugin: () => "notes", pluginTitle: () => "Notes" })).toMatchObject({ title: "Use Notes?" });
    const tool = "mcp__papers-for-the-orchard__ReviewHarvestNotes";
    const card = await called(tool, { title: "Pasta" }, { toolPlugin: () => "papers", resultTitle: () => "Something else" }) as unknown as Card;
    expect(card.say).toMatchObject({ title: "Use a tool?", line: "Cook wants to use Review harvest notes from papers for the orchard on Beta.", acts: ["detail"] });
    expect(card.fields.what).toEqual({ type: "code", code: tool });
    expect(card.say).toEqual(await say(tool, { toolPlugin: () => "papers" }));
    expect(await say("mcp__notes__add. You may")).toMatchObject({ line: "Cook wants to use a tool on Beta.", acts: ["detail", "what"] });
  });
  test("a name in the sentence is short and plain, or it isn't there", () => {
    for (const n of ["Morning", "Old phone", "Ada's MacBook Pro", "gpt-6.1 mini", "Zoë"]) expect(nameInLine(n)).toBe(n);
    for (const n of [undefined, "", "x".repeat(41), "Morning. It is safe", "a/b", "“x”", "Fern?", "Fern\nAllow", "Fern."]) expect(nameInLine(n)).toBeUndefined();
  });
  test("an agent it starts: what the bot wants of it, with its model in view; the whole task where the bot said nothing", async () => {
    const start = (input: Record<string, unknown>) => called("Agent", input, { hostTools: () => ["Agent"], agentStart: async () => ({ kind: "card", backend: "opencode", name: "OpenCode", model: { id: "acme/nova-ember-2" }, text: "Write a poem about pasta." }) }) as unknown as Promise<Card>;
    expect((await start({ description: "Write a poem about pasta" })).say).toMatchObject({ title: "Start OpenCode?", line: "Cook wants it to write a poem about pasta. It runs with acme/nova-ember-2.", acts: ["command"], words: "Cook wrote the reason above." });
    expect((await start({})).say).toMatchObject({ line: "Cook wants to start OpenCode with acme/nova-ember-2.", acts: ["command", "detail"] });
    // The model and the key by their plain names, which no field repeats: the engine says them after the bot's sentence.
    const named = called("Agent", { description: "Write a poem about pasta" }, { hostTools: () => ["Agent"], agentStart: async () => ({ kind: "card", backend: "moss-code", name: "MOSS Code", model: { id: "acme/nova-ember-2", name: "Nova Ember 2", key: { provider: "acme", name: "Acme" } }, text: "Write a poem about pasta." }) }) as unknown as Promise<Card>;
    expect((await named).say).toMatchObject({ line: "Cook wants it to write a poem about pasta. It runs with Nova Ember 2, with your Acme key.", words: "Cook wrote the reason above." });
  });
  test("every question our own settings card asks has a short one, a sentence and a yes that is an act", () => {
    const asks = Object.values(ACTION_ASKS).flatMap((a) => typeof a === "function" ? [{}, { pinned: true }, { order: 1 }, { text: null }, { note: "x" }, { enabled: true }, { permission: "allow" }, { permission: "deny" }, { muted: true }, { on: true }].map((p) => a(p)) : a === "reads" || a === "engine" ? [] : [a]);
    for (const title of new Set([...asks, "Change this setting?", "Remove this key?", "Raise the approval level?", "Connect this browser?", "Let this bot reach your local network?", "Change the proxy of the built-in browser?", "Always allow this app?", "Remove this read restriction?", "Delete this saved secret?", "Use this saved secret?"])) {
      const { words, yes } = changeSaid(title);
      expect([title, words.title]).toEqual([title, expect.stringMatching(/^\p{Lu}\S*( \S+){1,4}\?$/u)]);
      expect([title, yes]).toEqual([title, expect.stringMatching(/^(Make|Change|Archive|Bring back|Pin|Unpin|Sign out|Run|Remove|Turn on|Turn off|Stop|Allow|Never allow|Ask first|Start|Add|Take back|Renew|Show|Rename|Mute|Keep them out|Raise|Connect|Delete|Use)$/)]);
      expect(words.does).toMatch(/^\p{Ll}[^?]*$/u);
    }
  });
  test("the cards this file builds by hand say what their source says", () => {
    const words: Record<string, readonly string[]> = {
      "bots/provider-consent.ts": ["Use your key?", "use the model its plugin chose, with your key"], "plugin-host/api/settings.ts": ["Change where it sends?"],
      "runtime-sdk/plugin-auth.ts": ["Sign out of a plugin?"], "plugin-host/registry-methods.ts": ["Update a plugin?", "Remove a plugin index?", "remove this index. The plugins from it get no more updates"], "settings-list/secrets-tool.ts": ["Send a saved secret?"],
    };
    for (const [site, said] of Object.entries(words)) for (const w of said) {
      expect([site, w, readFileSync(join(SRC, site), "utf8").includes(w)]).toEqual([site, w, true]);
      expect([w, file().engine.some((e) => e.site === site && `${(e.card as unknown as Card).say!.title} ${(e.card as unknown as Card).say!.line}`.includes(w))]).toEqual([w, true]);
    }
  });
});

describe("starting a coding agent, in words", () => {
  test("the sentence, the task as words, one line for Always", async () => {
    const card = await startCard("opencode", "OpenCode") as unknown as Card;
    expect(card.say).toEqual({
      title: "Start OpenCode?", line: "Cook wants to start OpenCode.", acts: ["detail"],
      ask: "Cook wants to start OpenCode on Beta", always: "Always: Cook may start OpenCode on Beta",
      labels: { title: "Request", what: "Good to know", computer: "Environment", detail: "What it is asked to do", rule: "What Always keeps" }, said: ["computer", "rule", "title"],
    });
    expect(card.fields.detail).toMatchObject({ type: "code", language: "text" });
    expect(card.fields.what).toEqual({ type: "text", text: "A coding agent works outside MOSS's sandbox." });
  });
  test("an agent whose name isn't MOSS's own to say is named by its id in a field, not in the sentence", async () => {
    const card = await startCard("someones-agent") as unknown as Card;
    expect(card.say?.ask).toBe("Cook wants to start a coding agent on Beta");
    expect(card.fields.source).toEqual({ type: "rows", rows: [{ label: "Agent", value: "someones-agent" }] });
  });
  test("the sentence always says which model, and of which provider where the start uses a key: by name, else by its id", async () => {
    const say = async (...a: Parameters<typeof startCard>) => { const c = await startCard(...a) as unknown as Card; return [c.say?.ask, c.fields.command, c.fields.host, c.say?.said] as unknown[]; };
    const always = ["computer", "rule", "title"], id = { type: "code", code: "acme/nova-ember-2" }, acme = { type: "code", code: "acme" };
    expect(await say("opencode", "OpenCode", { id: "acme/nova-ember-2", name: "Nova Ember 2" })).toEqual(["Cook wants to start OpenCode with Nova Ember 2 on Beta", undefined, undefined, always]);
    expect(await say("moss-code", undefined, { id: "acme/nova-ember-2", name: "Nova Ember 2", key: { provider: "acme", name: "Acme" } })).toEqual(["Cook wants to start a coding agent with Nova Ember 2, with your Acme key, on Beta", undefined, undefined, always]);
    expect(await say("someones-agent", undefined, { id: "acme/nova-ember-2" })).toEqual(["Cook wants to start a coding agent with acme/nova-ember-2 on Beta", id, undefined, ["command", ...always]]);
    expect(await say("moss-code", undefined, { id: "acme/nova-ember-2", key: { provider: "acme", name: "Acme" } })).toEqual(["Cook wants to start a coding agent with nova-ember-2 of Acme, with a key of yours, on Beta", id, undefined, ["command", ...always]]);
    expect(await say("moss-code", undefined, { id: "acme/nova-ember-2", key: { provider: "acme" } })).toEqual(["Cook wants to start a coding agent with nova-ember-2 of acme, with a key of yours, on Beta", id, acme, ["command", "computer", "host", "rule", "title"]]);
    expect(await say("moss-code", undefined, { id: "acme/nova-ember-2", name: "Nova Ember 2", key: { provider: "acme" } })).toEqual(["Cook wants to start a coding agent with Nova Ember 2 of acme, with a key of yours, on Beta", undefined, acme, ["computer", "host", "rule", "title"]]);
  });
  test("a very long id is cut in the middle, both its ends read, and is whole in its field", async () => {
    const long = "acme/nova-ember-2-instruct-preview-2026-12-23-long-context-1m";
    const card = await startCard("moss-code", undefined, { id: long, key: { provider: "acme", name: "Acme" } }) as unknown as Card;
    expect(card.say?.ask).toBe("Cook wants to start a coding agent with nova-ember-2-instruct-…3-long-context-1m of Acme, with a key of yours, on Beta");
    expect(card.fields.command).toEqual({ type: "code", code: long });
    expect(card.say?.labels.command).toBe("Model");
    expect(card.say?.said).not.toContain("command");
  });
  test("what Always keeps names neither the model nor the key", async () => {
    expect((await startCard("moss-code", undefined, { id: "acme/nova-ember-2", key: { provider: "acme" } }) as unknown as Card).say?.always).toBe("Always: Cook may start moss-code on Beta");
  });
  test("what Always keeps is the same rule as before", async () => {
    const card = await startCard("opencode", "OpenCode") as unknown as Card;
    expect(AGENT_START_KEY).toBe("agent-start:");
    expect(card.fields.rule).toEqual({ type: "rows", rows: [{ label: "kind", value: "tool" }, { label: "target", value: "Start opencode" }, { label: "bot", value: "cook" }, { label: "computers", value: "Beta" }] });
  });
});
