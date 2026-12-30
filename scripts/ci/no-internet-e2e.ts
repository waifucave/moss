// No internet, for real, on a Linux runner (`.github/workflows/local-model.yml`): MOSS's engine in a network of its own whose one link this script takes
// down and brings up, with a provider of the person's at the far end of it (scripts/ci/pretend-provider.ts). While the link is down there is no
// network at all, as with Wi-Fi off. The card is answered as the app answers it, through the channel the engine mints for its frame.
//
//   NODE_EXTRA_CA_CERTS=<its certificate> MOSS_E2E_PROVIDER=https://203.0.113.1:8443 MOSS_E2E_LINK=moss1 bun scripts/ci/no-internet-e2e.ts <app's resources folder>
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { networkInterfaces } from "node:os";
import { check, events, home, OWN, prove, providerUrl, request } from "./local-model-harness";

const link = process.env.MOSS_E2E_LINK;
if (link === undefined || providerUrl === undefined) throw new Error("MOSS_E2E_LINK and MOSS_E2E_PROVIDER say which link and which provider");
const OWN_WORDS = "This is your own model.";
const until = async <T>(what: () => T | undefined | false | Promise<T | undefined | false>, ms = 240_000): Promise<T | undefined> => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(200)) { const v = await what(); if (v !== undefined && v !== false) return v; }
  return undefined;
};
async function network(up: boolean): Promise<void> {
  const r = spawnSync("sudo", ["-n", "ip", "link", "set", link!, up ? "up" : "down"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`the link wasn't set ${up ? "up" : "down"}: ${r.stderr}`);
  const there = () => (networkInterfaces()[link!] ?? []).some((a) => a.family === "IPv4");
  await until(() => there() === up, 20_000);
  if (up) await until(() => fetch(`${providerUrl}/asked`, { signal: AbortSignal.timeout(1_000) }).then((x) => x.ok, () => false), 30_000);
  const away = await fetch(`${providerUrl}/asked`, { signal: AbortSignal.timeout(2_000) }).then(() => false, () => true);
  console.log(`---- the network is ${up ? "back" : "off"}`);
  if (away === up) throw new Error(`the provider is ${away ? "out of reach" : "in reach"} with the link ${up ? "up" : "down"}`);
}

interface Card { id: string; hash: string; kind: string; change?: string; session?: string; fields: Record<string, { text?: string }>; options: { id: string; kind: string; label: string }[] }
/** The cards about the internet. The local model may ask for something of its own in a coding session (a file to write): that card is refused, as a
 *  person would who asked for one word. */
const cards = async (): Promise<Card[]> => {
  const all = (await request("card.list", {})).cards as Card[];
  for (const c of all) if (c.change !== "local-model") await answer(c, c.options.find((o) => o.kind === "deny")!.label);
  return all.filter((c) => c.change === "local-model");
};
const aCard = (session: string) => until(async () => (await cards()).find((c) => c.session === session), 30_000);
async function answer(card: Card, label: string): Promise<void> {
  // A card is answered in an open window of the app: this connection says that it has one.
  await request("presence.report", { windows: [{ window: "main", focused: true, visible: true, showing: null }] });
  const { channel } = await request("card.frame", { id: card.id });
  const got = await request("card.answer", { id: card.id, hash: card.hash, option: card.options.find((o) => o.label === label)!.id, proof: { via: "sealed-frame", frame: channel, input: "click", at: Date.now() } });
  check(`"${label}" is taken from the card`, got.accepted === true, got);
}
let from = 0;
const mark = (): void => { from = events.length; };
const heard = (session: string, type: string) => events.slice(from).filter((e) => e.event?.sessionId === session && e.event.type === type).map((e) => e.event);
const answers = (session: string): string[] => heard(session, "assistant_message").map((e) => e.text as string).filter((t) => t.trim() !== "");
const notes = (session: string): string[] => heard(session, "continuity_warning").map((e) => e.warning as string);
const send = (session: string, text: string) => { console.log(`     > ${text}`); return request("session.send", { id: session, message: { text, clientMessageId: crypto.randomUUID() } }); };
const localAnswer = (session: string, n = 1) => until(async () => (await cards(), answers(session).filter((t) => t !== OWN_WORDS).length >= n && notes(session).includes("local_model")));
const ownAnswer = (session: string, n = 1, ms = 60_000) => until(() => answers(session).filter((t) => t === OWN_WORDS).length >= n, ms);
const set = (id: string, value: string) => request("settings.set", { computer: "Studio", id, value });
const setting = async (id: string) => (await request("settings.list", {})).computers.find((c: { self: boolean }) => c.self).entries.find((e: { id: string }) => e.id === id)?.value;

await prove(async () => {
  const bot = (await request("bot.list", {})).bots[0].mainSession as string;
  const botId = (await request("bot.list", {})).bots[0].id as string;
  await request("bot.create", { name: "Wren" });
  const second = (await request("bot.list", {})).bots.find((b: { name: string }) => b.name === "Wren").mainSession as string;
  for (const id of [bot, second]) await request("session.attach", { id });

  await network(true);
  mark();
  await send(bot, "Hello.");
  check("with a connection the person's own model answers", await ownAnswer(bot) === true, answers(bot));
  const code = (await request("agent.start", { backend: "moss-code", computer: "Studio", root: "home/Studio/notes", prompt: "Hello." })).session as string;
  await request("session.attach", { id: code });
  await until(async () => ((await request("session.history", { id: code, limit: 50 })).events as { type: string }[]).some((e) => e.type === "turn_completed"), 60_000);

  // ASK, then Allow.
  await network(false);
  mark();
  await send(bot, "What is the capital of Australia? One word.");
  const card = await aCard(bot);
  check("a card asks", card?.fields.title?.text === "No internet. Use the local model instead?" && card.options.map((o) => o.label).join() === "Wait,Allow", card);
  await send(second, "What is the capital of Italy? One word.");
  await aCard(second);
  await send(code, "What is the capital of Spain? One word.");
  const moved = await aCard(code);
  await Bun.sleep(3_000);
  check("one card for three chats, where he wrote last", (await cards()).length === 1 && moved !== undefined, await cards());
  check("nothing answers before he does", [bot, second, code].every((s) => answers(s).length === 0), [bot, second, code].map(answers));
  check("each chat says its message waits", [bot, second, code].every((s) => notes(s).join() === "waiting_for_internet"), [bot, second, code].map(notes));
  await answer(moved!, "Allow");
  check("Allow: all three are answered by the local model, and say so", (await Promise.all([bot, second, code].map((s) => localAnswer(s)))).every(Boolean), [bot, second, code].map(answers));
  check("and right", /canberra/i.test(answers(bot).join()) && /rome/i.test(answers(second).join()) && /madrid/i.test(answers(code).join()), [bot, second, code].map(answers));
  mark();
  await send(second, "Say hello.");
  check("he isn't asked again", await localAnswer(second) === true && (await cards()).length === 0, answers(second));
  await network(true);
  await Bun.sleep(7_000);
  mark();
  await send(bot, "Are you back?");
  check("the connection back: his own model answers", await ownAnswer(bot) === true && notes(bot).length === 0, [answers(bot), notes(bot)]);
  const told = ((await (await fetch(`${providerUrl}/asked`)).json()) as string[]).at(-1) ?? "";
  check("and is told what was said meanwhile", told.includes("capital of Australia") && told.includes("Are you back?"), told);

  // ASK, then Wait.
  await network(false);
  mark();
  await send(bot, "First.");
  await answer((await aCard(bot))!, "Wait");
  await send(bot, "Second.");
  await send(second, "Third.");
  await Bun.sleep(10_000);
  check("Wait: nothing answers and nobody asks again", answers(bot).length + answers(second).length === 0 && (await cards()).length === 0, [answers(bot), await cards()]);
  await network(true);
  check("sent by themselves when the connection is back, to his own model", await ownAnswer(bot, 2) === true && await ownAnswer(second) === true && !notes(bot).includes("local_model"), [answers(bot), answers(second)]);

  // The connection back while the card is open.
  await network(false);
  mark();
  await send(bot, "Still there?");
  check("another time without internet: asked anew", await aCard(bot) !== undefined);
  await network(true);
  check("the card goes and his own model answers", await ownAnswer(bot) === true && (await cards()).length === 0, [answers(bot), await cards()]);

  // NEVER, then ALWAYS.
  await set("model.offline", "never");
  check("the setting is kept", await setting("model.offline") === "never", await setting("model.offline"));
  await network(false);
  mark();
  await send(bot, "Anyone?");
  await until(() => notes(bot).length > 0, 30_000);
  await Bun.sleep(5_000);
  check("Never: no card, no answer, and the chat says the message waits", (await cards()).length === 0 && answers(bot).length === 0 && notes(bot).join() === "waiting_for_internet", [await cards(), answers(bot), notes(bot)]);
  await set("model.offline", "always");
  check("Always, chosen meanwhile: what waited is answered by the local model", await localAnswer(bot) === true, answers(bot));
  mark();
  await send(second, "What is the capital of France? One word.");
  check("Always: answered at once, with no card", await localAnswer(second) === true && /paris/i.test(answers(second).join()) && (await cards()).length === 0, answers(second));
  await set("model.offline", "ask");

  // ROUTINES: one on a clock of its own. (That a run more than five minutes late is skipped, and its bot told: routines/tests/not-run.test.ts.)
  const folder = join(home, "routines", botId), R = "r_aaaaaaaaaaaa";
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "tide.md"), `---\nid: ${R}\nname: tide\nthread: new\ntriggers:\n  - schedule: "every 20s"\n---\nSay only: done.\n`);
  const runs = async () => (await request("routine.runs", { id: R })).runs as { outcome: string; session: string; summary?: string }[];
  const done = async (own: boolean) => (await runs()).some((r) => r.outcome === "done" && (r.summary ?? "").includes(OWN_WORDS) === own);
  mark();
  await until(async () => ((await request("routine.list", { bot: botId })).routines as { id: string }[]).some((r) => r.id === R), 90_000);
  await Bun.sleep(45_000);
  check("Skip: it doesn't run, and asks nobody", (await runs()).every((r) => r.outcome !== "done" && r.outcome !== "running") && (await cards()).length === 0, [await runs(), await cards()]);
  // (Its runs are followed as they come, so that one that doesn't end says what it was at.)
  const followed = new Set<string>();
  const follow = async (): Promise<void> => {
    for (const s of (await request("session.list", { bot: botId, kinds: ["side-thread"] })).sessions as { id: string }[]) if (!followed.has(s.id)) { followed.add(s.id); await request("session.attach", { id: s.id }).catch(() => undefined); }
  };
  const wrote = (): string => [...followed].map((id) => {
    const its = events.filter((e) => e.event?.sessionId === id), text = its.filter((e) => e.event.type === "assistant_delta").map((e) => e.event.delta as string).join("");
    return `${id}: ${its.filter((e) => e.event.type !== "assistant_delta").map((e) => e.event.type).join(" ")}; wrote ${text.length} characters: ${text.slice(0, 1_500)} ... ${text.slice(-500)}`;
  }).join("\n");
  await set("model.routinesOffline", "local");
  const ran = await until(async () => (await follow(), done(false))) === true;
  check("Run on the local model: it runs there", ran, await runs());
  if (!ran) console.log(wrote());
  await set("model.routinesOffline", "skip");
  check("the setting is kept", await setting("model.routinesOffline") === "skip", await setting("model.routinesOffline"));
  await network(true);
  check("the connection back: it runs on his own model", await until(() => done(true), 120_000) === true, await runs());
  await request("routine.edit", { bot: botId, id: R, patch: { paused: true } });
  await until(async () => (await runs()).every((r) => r.outcome !== "running"), 60_000);

  // A provider that refuses a key is no "no internet".
  await fetch(`${providerUrl}/refuse`, { method: "POST" });
  mark();
  await send(second, "Hello?");
  const refused = await until(() => heard(second, "agent_error")[0] ?? heard(second, "turn_completed")[0], 60_000);
  check("a refused key is an error as ever: no card, no note, no local answer", refused !== undefined && (await cards()).length === 0 && notes(second).length === 0 && answers(second).length === 0, [refused, await cards(), notes(second), answers(second)]);
  check("his default model is as he left it", (await request("models.list", {})).default === OWN);
});
