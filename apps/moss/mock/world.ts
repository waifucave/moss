// The mockup's sample data: the made-up engine of MOSS's own tests, with a longer conversation or two, behind the real seam the
// window's main process uses (MossEngine). A bot answers what is written to it with words from here.
import { MossEngine } from "../src/main/engine";
import { daemonEndpoint, dial } from "../src/main/client";
import { mossHello } from "../src/main/connection";
import { SealedFrames } from "../src/main/sealed";
import { settingsParams } from "../src/main/settings-calls";
import type { MossBridge } from "../src/shared/view";
import { startFakeEngine, type FakeEngine } from "../test/fake-engine/engine";

const MORE: Record<string, [who: "user" | "bot", text: string][]> = {
  luna: [
    ["user", "The hotel was the 2nd. I'll look for the other one."],
    ["bot", "Thanks, the hotel is filed under **December 2**. That leaves one receipt."],
    ["user", "What did we spend in all?"],
    ["bot", "**$412.60** so far.\n\n| Kind | Receipts | Total |\n|---|---|---|\n| Travel | 5 | $238.10 |\n| Food | 7 | $131.50 |\n| Office | 2 | $43.00 |"],
  ],
  juniper: [
    ["user", "Which one would you take?"],
    ["bot", "The 8:05. It is direct, and you are there before lunch."],
    ["user", "Book it, please."],
    ["bot", "It's held until six this evening. Shall I use the same card as last time?"],
  ],
  tansy: [
    ["user", "Is there parking nearby?"],
    ["bot", "Yes, a garage two streets away. It stays open until midnight."],
  ],
};
/** What the bots sent before that, for the search's tabs: hours ago, the words, the files (a picture by its file in mock/pictures). */
const FOUND: Record<string, [hours: number, text: string, files: [name: string, picture?: string][]][]> = {
  luna: [
    [75, "Here are this month's receipts, with a total for each week.", [["Receipts December.xlsx"]]],
    [50, "The hotel sent the invoice again: https://example.com/hotel/invoice-2041", []],
    [26, "I scanned the two paper ones.", [["Paper receipts.pdf"]]],
  ],
  juniper: [
    [122, "Three with a view of the water.", [["Harbour house.jpg", "harbour"], ["Dune cabin.jpg", "dunes"], ["Lighthouse room.jpg", "lighthouse"]]],
    [98, "The cabin can be booked at https://example.com/stays/dune-cabin and the train leaves at 9:12, see https://example.org/timetable/coast", []],
    [47, "Your tickets for the coast.", [["Train tickets.pdf"]]],
  ],
  tansy: [[146, "Three covers for the trip album. The second one is my favourite.", [["Cover one.png", "cover-one"], ["Cover two.png", "cover-two"], ["Cover three.png", "cover-three"]]]],
};
const ANSWERS = [
  "Done. I'll keep an eye on it and tell you if anything changes.",
  "Yes. Two things first:\n\n- The date is still open\n- I need the address\n\nThe rest is ready.",
  "I looked it up: it's open until seven today.",
];

/** What a bot says it is doing, and how long each stands (ms). */
const STEPS: [text: string, ms: number][] = [
  ["Thinking", 2_200], ["Reading your calendar", 2_000], ["Looking up trains to the coast", 2_400], ["Comparing two timetables", 1_800],
  ["Checking the weather for Friday", 2_400], ["Opening the booking page", 2_000], ["Working out what it costs in all", 10_000], ["Writing it up", 1_800],
];
/** The bots whose sample turn goes on and on, until they are written to. */
const busy = new Set(["luna"]);

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function sampleEngine(home: string): Promise<{ fake: FakeEngine; engine: MossEngine }> {
  const fake = await startFakeEngine({ home, world: "strip", noCards: true, peerPid: () => process.pid });
  for (const [bot, sent] of Object.entries(FOUND)) {
    for (const [hours, text, files] of sent) {
      const entries = await Promise.all(files.map(async ([name, picture], n) => ({ n, name, kind: picture !== undefined ? "picture" : "file", state: "ok", ...(picture !== undefined ? { preview: Buffer.from(await Bun.file(`${import.meta.dir}/pictures/${picture}.jpg`).arrayBuffer()).toString("base64") } : {}) })));
      fake.say(bot, { type: "assistant_message", text, ts: Date.now() - hours * 3_600_000, ...(entries.length > 0 ? { files: entries } : {}) });
    }
  }
  for (const [bot, talk] of Object.entries(MORE)) {
    for (const [who, text] of talk) fake.say(bot, who === "user" ? { type: "user_message", text, clientName: "MOSS" } : { type: "assistant_message", text });
  }
  // A question that is open, as the iPad's sample has it.
  fake.say("juniper", { type: "question_asked", callId: "ask_pair", questions: [
    { header: "Trip", question: "Which day should I book the train for?", multiSelect: false, options: [{ label: "Friday" }, { label: "Saturday" }] },
    { header: "Seat", question: "Which seats do you want?", multiSelect: true, options: [{ label: "Window" }, { label: "Aisle" }, { label: "Table" }] },
  ] });
  const client = await dial(daemonEndpoint(home));
  if (client === undefined) throw new Error("the made-up engine doesn't answer");
  await client.request("protocol.prove", { nonce: "mock" });
  await client.request("protocol.hello", mossHello(fake.token, "0.124.0", 1));
  const engine = new MossEngine(new SealedFrames("moss"));
  client.onNotification((method, params) => engine.notification(method, params));
  engine.setConnection("connected");
  await engine.attach(client);
  void (async () => {
    for (let i = 0; busy.has("luna"); i++) {
      const [text, ms] = STEPS[i % STEPS.length]!;
      fake.hear("luna", { type: "turn_step", seq: 0, ts: Date.now(), text });
      await wait(ms);
    }
  })();
  return { fake, engine };
}

/** The window's bridge over that engine, as the main process wires it; what needs a real computer (a file dialog, a browser, the
 *  microphone) does nothing here. */
export function bridgeOver(engine: MossEngine, fake: FakeEngine): MossBridge {
  let turn = 0;
  /** A bot that is stopped: its sample turn ends where it is. */
  const quiet = (bot: string): void => {
    turn++;
    busy.delete(bot);
    fake.feed.set({ subject: { kind: "bots", id: bot }, state: "idle", name: engine.view().bots.find((b) => b.id === bot)?.name ?? bot, since: Date.now() });
  };
  const answerSoon = async (bot: string): Promise<void> => {
    const name = engine.view().bots.find((b) => b.id === bot)?.name ?? bot;
    const mood = (state: "thinking" | "working" | "done", tool?: string): void => fake.feed.set({ subject: { kind: "bots", id: bot }, state, name, ...(tool !== undefined ? { tool } : {}), since: Date.now() });
    const mine = ++turn;
    busy.delete(bot);
    await wait(500);
    mood("thinking");
    for (const [text, ms] of STEPS) {
      if (turn !== mine) return;
      fake.hear(bot, { type: "turn_step", seq: 0, ts: Date.now(), text });
      await wait(ms);
    }
    fake.say(bot, { type: "assistant_message", text: ANSWERS[mine % ANSWERS.length]! });
    mood("done");
  };
  const none = () => () => {};
  return {
    view: async () => engine.view(), onView: (fn) => engine.onView(fn), showing: () => {}, pendingShow: async () => undefined, onShow: none,
    conversation: (bot, before) => engine.conversation(bot, before), onMessage: (fn) => engine.onMessage(fn), onConversationReset: (fn) => engine.onConversationReset(fn),
    send: async (bot, text) => {
      const sent = await engine.send(bot, text.trim() === "" ? "(a file)" : text, crypto.randomUUID());
      if (sent.ok) void answerSoon(bot);
      return sent;
    },
    pickAttachments: async () => [{ id: crypto.randomUUID(), name: "Receipts.pdf", kind: "file" }], dropAttachments: async () => [], releaseAttachments: () => {},
    createBot: (name, model, face, effort, instructions) => engine.createBot(name, model, face, effort, instructions),
    markRead: (bot) => engine.markRead(bot, Date.now()), placeBot: (bot, to) => engine.placeBot(bot, to), pinBot: (bot, pinned) => engine.pinBot(bot, pinned),
    routines: (bot) => engine.routines(bot), routineInstructions: (bot, id) => engine.routineInstructions(bot, id), runRoutine: (id) => engine.runRoutine(id), editRoutine: (bot, id, patch) => engine.editRoutine(bot, id, patch),
    botHome: (bot, path) => engine.botHome(bot, path), memory: (bot) => engine.memory(bot), memoryFile: (bot, path) => engine.memoryFile(bot, path),
    pictures: (bot) => engine.pictures(bot), openPicture: (id) => engine.openPicture(id), closePicture: (id) => engine.closePicture(id), onPictureFrame: none,
    cardFrame: async () => undefined, onCardHeight: none, onCardSaid: none, talk: () => {}, pictureInput: () => {},
    plugins: () => engine.plugins(), setAvailability: (server, tool, to) => engine.setAvailability(server, tool, to), setPermission: (server, tool, to) => engine.setPermission(server, tool, to), addPlugin: async () => ({ ok: false, why: "The mockup adds no plugins." }),
    settings: () => engine.settings(), settingsCall: (method, params) => engine.settingsCall(method, settingsParams(method, params)), botSettings: (bot) => engine.botSettings(bot), setBotSetting: (bot, plugin, key, value) => engine.setBotSetting(bot, plugin, key, value),
    retryEngine: async () => {}, appearance: () => engine.appearance(), setAppearance: (theme) => engine.setAppearance(theme), appIcon: async () => "auto", setAppIcon: async () => true,
    notifications: () => engine.notifications(), setNotification: (key, on) => engine.setNotification(key, on), setLevel: (computer, level) => engine.setLevel(computer, level), setAttachMode: (mode) => engine.setAttachMode(mode), setBotToolType: (bot, value) => engine.setBotToolType(bot, value),
    submitSecret: async () => false, pairBegin: async () => ({ ok: false, why: "The mockup pairs nothing." }), pairJoin: async () => ({ ok: false, why: "The mockup pairs nothing." }), pairCancel: async () => true, removeDevice: async () => false,
    signIn: async () => ({ ok: false, why: "The mockup signs in nowhere." }), signOut: async () => false, accountSignIn: async () => ({ ok: false, why: "The mockup signs in nowhere." }), accountSignOut: async () => ({ ok: false, why: "The mockup signs in nowhere." }),
    botRecord: (id) => engine.botRecord(id), botInstructions: (id) => engine.botInstructions(id), editBot: (id, patch) => engine.editBot(id, patch), archiveBot: (id) => engine.archiveBot(id), archivedBots: () => engine.archivedBots(), restoreBot: (id) => engine.restoreBot(id),
    deleteBot: async () => false, deleteConversation: async () => false, deleteAccount: async () => false, eraseEverything: async () => false,
    retry: (bot) => engine.retry(bot), stop: async (bot) => { const said = await engine.stop(bot); quiet(bot); return said; }, answer: (bot, call, answers, notes) => engine.answerQuestion(bot, call, answers, notes), skipQuestion: (bot, call) => engine.answerQuestion(bot, call, {}, undefined, true),
    openLink: async () => true, codingSessions: (ids) => engine.codingSessions(ids), openCodingSession: async () => false,
    models: () => engine.models(), setup: () => engine.setup(), setupProviders: () => engine.setupProviders(), openTerms: async () => false, setDefaultModel: (model) => engine.setDefaultModel(model), skipSetup: () => engine.skipSetup(),
    sandbox: () => engine.sandbox(), setUpSandbox: () => engine.sandbox(), screenGrants: () => engine.screenGrants(), askScreenGrants: () => engine.screenGrants(), cliPath: () => engine.cliPath(), setCliPath: () => engine.cliPath(),
    version: () => engine.version(), relay: () => engine.relay(), setRelay: (choice) => engine.setRelay(choice), noticesSeen: (id) => engine.noticesSeen(id), noticesDismiss: (id) => engine.noticesDismiss(id),
  };
}
