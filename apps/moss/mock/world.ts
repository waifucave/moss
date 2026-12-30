// The mockup's sample data: the made-up engine of MOSS's own tests, with a longer conversation or two, behind the real seam the
// window's main process uses (MossEngine). A bot answers what is written to it with words from here.
import { MossEngine } from "../src/main/engine";
import { daemonEndpoint, dial } from "../src/main/client";
import { mossHello } from "../src/main/connection";
import { SealedFrames } from "../src/main/sealed";
import { settingsParams } from "../src/main/settings-calls";
import type { PictureFrameView, Attached, Message, MossBridge, MossView, RoutineRow, RoutineTrigger, ShownFile } from "../src/shared/view";
import { scheduleWords } from "../src/window/panel/when";
import { SAMPLE_CARDS } from "./cards";
import { sampleFile } from "./files";
import { startFakeEngine, type FakeEngine } from "../test/fake-engine/engine";
import { sampleStarts } from "../test/fake-engine/routine-starts";
import { components, PICTURES } from "./components";

const MORE: Record<string, [who: "user" | "bot", text: string][]> = {
  luna: [
    ["user", "The hotel was the 2nd. I'll look for the other one."],
    ["bot", "Thanks, the hotel is filed under **December 2**. That leaves one receipt."],
    ["user", "What did we spend in all?"],
    ["bot", "**$412.60** so far.\n\n| Kind | Receipts | Total |\n|---|---|---|\n| Travel | 5 | $238.10 |\n| Food | 7 | $131.50 |\n| Office | 2 | $43.00 |\n\nThe lines I add to the sheet:\n\n```csv\ndate,place,total\n2026-12-02,Hotel,182.40\n```"],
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
    ["user", "What shall I cook tonight?"],
    ["bot", "Something warm, I would say. It's cold out."],
  ],
};
/** What the bots sent before that, for the search's tabs: hours ago, the words, the files (a picture, or a document's first page, by its file in mock/pictures). */
const FOUND: Record<string, [hours: number, text: string, files: [name: string, picture?: string, page?: string][]][]> = {
  luna: [
    [75, "Here are this month's receipts, with a total for each week.", [["Receipts December.csv", undefined, "receipts"]]],
    [50, "The hotel sent the invoice again: https://example.com/hotel/invoice-2041", []],
    [26, "I scanned the two paper ones.", [["Paper receipts.pdf", undefined, "scan"]]],
  ],
  juniper: [
    [122, "Three with a view of the water.", [["Harbour house.jpg", "harbour"], ["Dune cabin.jpg", "dunes"], ["Lighthouse room.jpg", "lighthouse"]]],
    [98, "The [dune cabin](https://example.com/stays/dune-cabin) is free that weekend, and the train leaves at 9:12, see the [coast timetable](https://example.org/timetable/coast)", []],
    [4, "The cabin's owner sent this one this morning.", [["View from the porch.jpg", "porch"]]],
    [150, "The ferry, and the walk from the harbour.", [["Ferry.jpg", "ferry"], ["Coast walk.gpx"], ["Ferry times.pdf", undefined, "ticket"]]],
    [47, "Your tickets for the coast.", [["Train tickets.pdf", undefined, "ticket"]]],
  ],
  wren: [[76, "The numbers for December.", [["Weekly numbers.xlsx", undefined, "receipts"]]], [28, "The broken links, with what I put in their place.", [["Broken links.md", undefined, "scan"]]],
    [320, "Everything from the old site, in case we need it.", [["Old site.zip"]]], [410, "The colours of the new one.", [["Theme colours.json"]]]],
  fig: [[190, "The parts to buy for the shelves.", [["Parts to buy.csv", undefined, "receipts"]]], [260, "How the shelves go together, in slides.", [["Shelf steps.key"]]], [262, "A shelf bracket for the printer.", [["Bracket.stl"]]]],
  ember: [[60, "The dentist's form, filled in as far as I could.", [["Dentist form.pdf", undefined, "scan"]]], [230, "The birthdays of this year, for your calendar.", [["Birthdays.ics"]]], [300, "Your talk from Tuesday, written down.", [["Tuesday talk.m4a"], ["Tuesday talk.docx", undefined, "scan"]]]],
  pip: [[90, "The guest list, with who can come.", [["Guest list.xlsx", undefined, "receipts"]]], [170, "Two invitations to choose from.", [["Garden invitation.png", "garden"], ["Evening invitation.png", "stars"]]]],
  tansy: [[146, "Three covers for the trip album. The second one is my favourite.", [["Cover one.png", "cover-one"], ["Cover two.png", "cover-two"], ["Cover three.png", "cover-three"]]],
    [20, "The first page of the album.", [["Album page.png", "album"]]], [180, "Dinners for the week, and what to buy for them.", [["Week of dinners.md", undefined, "scan"], ["Shopping list.txt", undefined, "scan"]]], [340, "The market on Saturday, as a short film.", [["Market.jpg", "market"], ["Market walk.mp4"]]]],
};
/** A file with a long name in every bot's folder. */
/** What the samples of the library read as. */
const LIBRARY_TEXTS: Readonly<Record<string, string>> = {
  "o.a1.Release notes.md": "# What is new\n\n- Routines stand in cards, one for each bot\n- The library holds every file\n- Settings fill the window\n\nThe older ones stay readable where they were.\n",
  "o.a2.landing.html": "<!doctype html>\n<title>The workshop</title>\n<h1>The workshop</h1>\n<p>Two days by the harbour, in May.</p>\n",
};
const SAMPLES: [name: string, picture: string, kind: "image" | "file"][] = [["Lighthouse room.jpg", "lighthouse", "image"], ["Dune cabin.jpg", "dunes", "image"], ["Receipts December.csv", "receipts", "file"]];
/** Something in every tab: routines for the bots the made-up engine has none for, and what each remembers. */
const ROUTINES: Record<string, [name: string, when: string, spec: string][]> = {
  luna: [["Sort the week's receipts", "Fridays at 18:00", "0 18 * * 5"], ["Check the bank statement", "Mondays at 8:00", "0 8 * * 1"], ["Name new scans", "Every day at 20:00", "0 20 * * *"]],
  juniper: [["Watch train prices", "Every day at 7:00", "0 7 * * *"], ["Weather for the weekend", "Thursdays at 17:00", "0 17 * * 4"]],
  tansy: [["Plan next week's dinners", "Saturdays at 10:00", "0 10 * * 6"], ["Tell me when Anna writes", "When Anna Example writes to you in Slack, looked at every 15 minutes", ""]],
  ember: [["Tomorrow's calendar", "Every day at 21:00", "0 21 * * *"], ["Remind me of birthdays", "Mondays at 9:00", "0 9 * * 1"]],
  pip: [["Answer new invitations", "Weekdays at 12:00", "0 12 * * 1-5"], ["A new order came", "a webhook URL with its key", ""], ["Somebody rang", "a webhook URL with its key", ""]],
  wren: [["Look for broken links", "Mondays at 6:00", "0 6 * * 1"], ["Weekly numbers", "Mondays at 9:00", "0 9 * * 1"]],
};
/** What a plugin's trigger waits for, for the samples it starts (the ones without a time). */
const WAITS = new Map<string, RoutineTrigger>([["tansy-1", { type: "slack", title: "When a Slack message comes", fields: { in: "U0ANNA00001" }, names: { in: "Anna Example" },
  note: "MOSS looks by itself. With one more key Slack tells it at once, and anywhere: Settings, Plugins, Slack says how. It can be added at any time.",
  form: [{ key: "in", title: "Channel or person", required: true, example: "https://example.slack.com/archives/C0123456789" }, { key: "from", title: "From" }, { key: "words", title: "With the words" }, { key: "every", title: "Looks every", example: "30m" }] }]]);
/** Made up: where a service would call to start these; the second has no address yet. */
const HOOKS = new Map<string, { url?: string; keyGiven?: true }>([["pip-1", { url: "https://hooks.example.com/t0sample/pip-1", keyGiven: true }], ["pip-2", {}]]);
/** What was changed on a routine of the samples; one is paused from the start. */
const changed = new Map<string, { name?: string; paused?: boolean; spec?: string; text?: string; thread?: RoutineRow["thread"] }>([["luna-2", { paused: true }]]);
/** The ones the person removed. */
const removed = new Set<string>();
/** What the person made in the mockup. */
const made = new Map<string, { row: RoutineRow; text: string }[]>();
const sampleRoutines = (bot: string) => (ROUTINES[bot] ?? [["Tidy the downloads folder", "Fridays at 19:00", "0 19 * * 5"]]).map(([name, schedule, scheduleSpec], i) => {
  const id = `${bot}-${i}`, now = changed.get(id), paused = now?.paused ?? false;
  return { id, name: now?.name ?? name, schedule: now?.spec !== undefined ? scheduleWords(now.spec) : schedule, ...(WAITS.has(id) || HOOKS.has(id) ? {} : { scheduleSpec: now?.spec ?? scheduleSpec }), paused, state: paused ? "paused" as const : "active" as const, thread: now?.thread ?? (i === 0 ? "main" as const : "fork" as const) };
}).filter((r) => !removed.has(r.id));
const madeOf = (bot: string, id: string) => made.get(bot)?.find((m) => m.row.id === id);
const remembers = (bot: string): [path: string, text: string][] => [
  ["About you.md", "Prefers short answers. Up at seven, no messages after ten in the evening.\n"],
  ["People.md", "Jo likes window seats. Kim is vegetarian. The book club meets every other Thursday.\n"],
  ...(bot === "luna" ? [["Receipts.md", "One table a month, a total for each week. Hotels count as travel.\n"] as [string, string]] : bot === "juniper" ? [["Trips.md", "The coast in January, by train, window seats. A cabin rather than a hotel.\n"] as [string, string]] : []),
];
/** The bot the person sends pictures and files to; opening it also puts some in the message box (app.tsx). */
const WITH_FILES = "wren";
const small = async (picture: string): Promise<string> => Buffer.from(await Bun.file(`${import.meta.dir}/pictures/${picture}.jpg`).arrayBuffer()).toString("base64");
/** The bot whose conversation has every component. */
const ALL_OF_THEM = "fig";
/** Replies to older messages, a reaction of the bot's, a corrected message and one taken back: minutes ago, whose, the words, and by its words the
 *  message each answers. The engine says none of this yet: it is put on the messages as they go to the window. */
const REPLIES = "ember";
type Mark = { to?: string; toId?: string; reaction?: string; edited?: true; takenBack?: true };
const TALK: [ago: number, from: "user" | "bot", text: string, mark?: Mark][] = [
  [90, "user", "Can you book us the train to the coast on Friday?"],
  [89, "bot", "Booked: the 9:40, coach 4, seats 31 and 32."],
  [88, "bot", "Your dentist can also see you on Tuesday at 11."],
  [86, "user", "Is one of the two by the window?", { to: "Booked: the 9:40, coach 4, seats 31 and 32." }],
  [85, "bot", "Both are now: I changed them to seats 35 and 36.", { to: "Is one of the two by the window?", edited: true }],
  [82, "user", "Tuesday works, thanks!", { to: "Your dentist can also see you on Tuesday at 11.", reaction: "👍" }],
  [81, "bot", "It's on Wednesday then.", { takenBack: true }],
  [80, "bot", "It's in your calendar."],
  [78, "bot", "The 9:40 leaves from platform 3, not 5.", { to: "Both are now: I changed them to seats 35 and 36." }],
];
/** What a bot answers in a thread; every third stands beside it, in the chat. */
const IN_THREAD = ["Yes, that stays as it is.", "I wrote it on the ticket too.", "By the way, it looks like rain on Friday. Take a jacket."];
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
  const fake = await startFakeEngine({ home, world: "strip", noCards: true, notices: [{ id: "n1", kind: "update", text: "A new version of MOSS is ready. It is put in when you restart.", first: Date.now() - 20 * 60_000, at: Date.now() - 20 * 60_000, count: 1, seen: false }], peerPid: () => process.pid });
  for (const [bot, sent] of Object.entries(FOUND)) {
    for (const [hours, text, files] of sent) {
      const entries = await Promise.all(files.map(async ([name, picture, page], n) => ({ n, name, kind: picture !== undefined ? "picture" : "file", state: "ok", ...((picture ?? page) !== undefined ? { preview: Buffer.from(await Bun.file(`${import.meta.dir}/pictures/${picture ?? page}.jpg`).arrayBuffer()).toString("base64") } : {}) })));
      fake.say(bot, { type: "assistant_message", text, ts: Date.now() - hours * 3_600_000, ...(entries.length > 0 ? { files: entries } : {}) });
    }
  }
  for (const [bot, talk] of Object.entries(MORE)) {
    for (const [who, text] of talk) fake.say(bot, who === "user" ? { type: "user_message", text, clientName: "MOSS" } : { type: "assistant_message", text });
  }
  // What the person sends with a message: one picture, several, files, and both.
  const mine = async (text: string, images: string[], files: [name: string, page: string][] = []): Promise<void> => {
    fake.say(WITH_FILES, { type: "user_message", text, clientName: "MOSS",
      ...(images.length > 0 ? { images: await Promise.all(images.map(async (p) => ({ path: `/sample/${p}.jpg`, preview: await small(p) }))) } : {}),
      ...(files.length > 0 ? { files: await Promise.all(files.map(async ([name, page]) => ({ path: `/sample/${name}`, preview: await small(page) }))) } : {}) });
  };
  const back = (text: string): void => { fake.say(WITH_FILES, { type: "assistant_message", text }); };
  await mine("Is this the house we stayed in last year?", ["harbour"]);
  back("Yes, the harbour house. You had the room on the left.");
  await mine("Which of these should go on the cover?", ["cover-one", "cover-two", "cover-three"]);
  back("The second. The night sky leaves room for a title.");
  await mine("Here are the receipts for December.", [], [["Receipts December.csv", "receipts"], ["Paper receipts.pdf", "scan"]]);
  back("Got them. Everything adds up to **$412.60**.");
  await mine("And this one belongs to the trip.", ["dunes"], [["Train tickets.pdf", "ticket"]]);
  back("Filed with the trip.");
  // Every component a bot can put in a reply, in one conversation.
  const shots = await Promise.all(PICTURES.map(async ([name, picture], i) => ({ n: i + 1, name, kind: "picture", state: "ok", preview: Buffer.from(await Bun.file(`${import.meta.dir}/pictures/${picture}.jpg`).arrayBuffer()).toString("base64") })));
  const sheet = [{ n: 1, name: "Receipts December.csv", kind: "file", state: "ok" }];
  for (const { text, files } of components) fake.say(ALL_OF_THEM, { type: "assistant_message", text, ...(files !== undefined ? { files: files === "pictures" ? shots : sheet } : {}) });
  fake.say(ALL_OF_THEM, { type: "question_asked", callId: "ask_all", questions: [{ header: "Day", question: "Which day suits you?", multiSelect: false, options: [{ label: "Friday" }, { label: "Saturday", description: "The later train" }] }] });
  fake.say("tansy", { type: "question_asked", callId: "ask_dinner", questions: [{ header: "Dinner", question: "Which one shall I write the shopping list for?", multiSelect: false, options: [{ label: "Something quick" }, { label: "Use my leftovers" }, { label: "Vegetable curry with rice" }] }] });
  for (const [ago, from, text] of TALK) fake.say(REPLIES, { type: from === "user" ? "user_message" : "assistant_message", text, ts: Date.now() - ago * 60_000 });
  // Sites everybody knows, by their signs.
  fake.say("juniper", { type: "user_message", text: "Which walk was it again? https://www.youtube.com/watch?v=aqz-KE-bpKQ", clientName: "MOSS" });
  fake.say("juniper", { type: "assistant_message", text: "The walk is on https://youtu.be/aqz-KE-bpKQ\n\nThe map I made for it is in https://github.com/example/coast-walks and the question about the ferry is https://github.com/example/coast-walks/issues/42\n\nI fixed the ferry times in https://github.com/example/coast-walks/commit/4f1c9a27be03d5586ac1f0e97d2b84c6a5e3107d\n\nThe ferry's own page is https://example.org/ferry\n\nDelays are on https://x.com/example_rail and people share tips in https://www.reddit.com/r/example/\n\nI read https://en.wikipedia.org/wiki/Narrow-gauge_railway for the history, made https://open.spotify.com/playlist/example for the way and found https://mp.weixin.qq.com/s/example too" });
  // Two questions at once: a card each.
  fake.say("juniper", { type: "question_asked", callId: "ask_pair", questions: [
    { header: "Trip", question: "Which day should I book the train for?", multiSelect: false, options: [{ label: "Friday" }, { label: "Saturday" }] },
    { header: "Seat", question: "Which seats do you want?", multiSelect: true, options: [{ label: "Window" }, { label: "Aisle" }, { label: "Table" }] },
  ] });
  const day = 3_600_000, coding = (id: string, bot: string, title: string, backend: string, status: string, ago: number) => ({ id, kind: "coding", bot, computer: "Studio", title, status, startedAt: Date.now() - ago - day, updatedAt: Date.now() - ago, backend });
  fake.coding.sessions = [
    coding("a1", "luna", "Read the receipts into one table", "claude-code", "prompting", 20_000),
    coding("a2", "luna", "Check the totals against the bank", "codex", "idle", 40 * 60_000),
    coding("a3", "juniper", "Watch the timetable for changes", "opencode", "prompting", 60_000),
    coding("a4", "luna", "Tidy the scans folder", "opencode", "failed", 5 * day),
    coding("a5", "wren", "Fix the broken links in the docs", "codex", "idle", 7 * day),
    coding("a6", "luna", "Rename the invoices by date", "claude-code", "idle", 24 * day),
    coding("a7", "luna", "Find last year's tax folder", "codex", "idle", 50 * day),
  ];
  const mark = async (id: string, name: string, color?: string) => ({ id, name, ...(color !== undefined ? { color } : {}), icon: { mediaType: "image/svg+xml", at: Date.now(), data: Buffer.from(await Bun.file(`${import.meta.dir}/../../../plugins/moss/plugins/agent-${id}/${id}.svg`).arrayBuffer()).toString("base64") } });
  fake.coding.backends = await Promise.all([mark("claude-code", "Claude Code", "#D97757"), mark("codex", "Codex", "#484FF6"), mark("opencode", "OpenCode")]);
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
export function bridgeOver(engine: MossEngine, fake: FakeEngine, home: string): MossBridge & { copyOf: (file: ShownFile) => Promise<string>; cardSaid: (id: string, what: string, words: string) => void } {
  let turn = 0;
  const attached = new Map<string, { path: string; preview?: string }>();
  const drawn = new Map<string, string>();
  const handed = new Set<(bot: string, items: Attached[]) => void>();
  /** Keeps a shown file for the next message, as main does with one that is picked. */
  const keep = (file: ShownFile): Attached => {
    const id = crypto.randomUUID(), plain = file.preview?.split(",").at(-1);
    attached.set(id, { path: `/sample/${file.name}`, ...(plain !== undefined ? { preview: plain } : {}) });
    return { id, name: file.name, kind: file.kind, ...(file.preview !== undefined ? { preview: file.preview } : {}) };
  };
  const copyOf = (file: ShownFile): Promise<string> => sampleFile(home, file);
  /** The library's calls, as the engine answers them: what the sample conversations hold, and some of the agents' and the person's own. */
  const library = async (method: string, p: Record<string, unknown>): Promise<unknown> => {
    if (method === "library.space") return { on: "Studio", bytes: 48_200_000, files: 31, waiting: [] };
    if (method === "library.open") return { name: "", exists: true };
    if (method === "library.preview" || method === "library.read") {
      const id = String(p.id), picture = drawn.get(id)?.split(",").at(-1), text = LIBRARY_TEXTS[id];
      return method === "library.preview" ? (picture !== undefined ? { picture } : text !== undefined ? { text: text.slice(0, 600) } : {})
        : { name: id, ...(picture !== undefined ? { dataBase64: picture, mediaType: "image/jpeg" } : text !== undefined ? { text } : {}) };
    }
    type Item = { id: string; name: string; kind: string; at: number; computer: string; title?: string; session?: string; bot?: { id: string; name: string }; kept?: { files: string[]; bot?: string; attached?: true }; own?: { folder: string }; off?: true };
    const now = Date.now(), items: Item[] = [
      { id: "o.a1.Release notes.md", name: "Release notes.md", kind: "document", at: now - 3 * 3_600_000, computer: "Studio", session: "a1", title: "Write the release notes" },
      { id: "o.a2.landing.html", name: "landing.html", kind: "page", at: now - 26 * 3_600_000, computer: "Studio", session: "a2", title: "A page for the workshop" },
      { id: "o.a3.Measurements.xlsx", name: "Measurements.xlsx", kind: "sheet", at: now - 50 * 3_600_000, computer: "Laptop", session: "a3", title: "Read the sensors", off: true },
      { id: "p.Studio/Letter to the landlord.docx", name: "Letter to the landlord.docx", kind: "document", at: now - 74 * 3_600_000, computer: "Studio", own: { folder: "MOSS/Library" } },
    ];
    for (const b of engine.view().bots) {
      const page = await engine.conversation(b.id);
      for (const m of "waiting" in page ? [] : page.messages) for (const [i, f] of (m.files ?? []).entries()) {
        const id = `k.${b.id}.${m.id}.${i}`, end = f.name.split(".").at(-1)?.toLowerCase() ?? "";
        if (f.preview !== undefined) drawn.set(id, f.preview);
        items.push({ id, name: f.name, at: m.at, computer: "Studio", title: b.name, bot: { id: b.id, name: b.name }, kept: { files: [id], bot: b.name, ...(m.from === "user" ? { attached: true as const } : {}) }, kind: f.kind === "image" || /^(jpe?g|png)$/.test(end) ? "picture" : /^(csv|xlsx?)$/.test(end) ? "sheet" : /^pptx?$/.test(end) ? "slides" : /^(pdf|docx?|md|txt)$/.test(end) ? "document" : "file" });
      }
    }
    const words = String(p.query ?? "").toLowerCase().split(/\s+/).filter(Boolean), kinds = p.kinds as string[] | undefined;
    const by = (i: Item): string => (i.own !== undefined || i.kept?.attached === true ? "person" : i.session !== undefined ? "sessions" : "bots");
    const found = items.filter((i) => words.every((w) => i.name.toLowerCase().includes(w) || i.bot?.name.toLowerCase().includes(w) === true) && (kinds === undefined || kinds.includes(i.kind)) && (p.by === undefined || by(i) === p.by) && (p.bot === undefined || i.bot?.id === p.bot));
    return { items: found.sort((a, b) => (p.sort === "name" ? a.name.localeCompare(b.name) : p.sort === "oldest" ? a.at - b.at : b.at - a.at)), more: false, asking: false };
  };
  /** A bot that is stopped: its sample turn ends where it is. */
  const quiet = (bot: string): void => {
    turn++;
    busy.delete(bot);
    fake.feed.set({ subject: { kind: "bots", id: bot }, state: "idle", name: engine.view().bots.find((b) => b.id === bot)?.name ?? bot, since: Date.now() });
  };
  const moodOf = (bot: string) => {
    const name = engine.view().bots.find((b) => b.id === bot)?.name ?? bot;
    return (state: "thinking" | "working" | "done", tool?: string): void => fake.feed.set({ subject: { kind: "bots", id: bot }, state, name, ...(tool !== undefined ? { tool } : {}), since: Date.now() });
  };
  const answerSoon = async (bot: string): Promise<void> => {
    const mood = moodOf(bot);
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
  const marks = new Map(TALK.flatMap(([, , text, mark]) => (mark !== undefined ? [[text, mark] as const] : []))), idOf = new Map<string, string>();
  // What is said next and answers something, until it is heard; then by its id. And each bot's newest message of the person's.
  const coming: { bot: string; text: string; mark: Mark }[] = [], byId = new Map<string, Mark>(), lastMine = new Map<string, string>();
  const threads = new Map<string, number>();
  // The person's own reactions, and each message as it was last given, to give it again with them.
  const own = new Map<string, Record<string, string>>(), given = new Map<string, Message>(), listening = new Set<(bot: string, m: Message) => void>();
  /** Two answers in the thread, then one beside it, which closes it. */
  const answerInThread = async (bot: string): Promise<void> => {
    const mine = ++turn, n = (threads.get(bot) ?? 0) + 1;
    threads.set(bot, n);
    busy.delete(bot);
    const mood = moodOf(bot);
    await wait(700);
    for (const step of ["Thinking", "Looking at the booking"]) {
      if (turn !== mine) return;
      mood("thinking");
      fake.hear(bot, { type: "turn_step", seq: 0, ts: Date.now(), text: step });
      await wait(1_500);
    }
    if (turn !== mine) return;
    const text = IN_THREAD[(n - 1) % IN_THREAD.length]!;
    if (n % 3 !== 0) coming.push({ bot, text, mark: { toId: lastMine.get(bot)! } });
    fake.say(bot, { type: "assistant_message", text });
    mood("done");
  };
  const marked = (bot: string, m: Message): Message => {
    if (m.from === "user") lastMine.set(bot, m.id);
    const at = `${bot}/${m.id}`, i = byId.has(at) ? -1 : coming.findIndex((c) => c.bot === bot && c.text === m.text);
    if (i >= 0) byId.set(at, coming.splice(i, 1)[0]!.mark);
    if (bot === REPLIES) idOf.set(m.text, m.id);
    const { to, toId, ...said } = byId.get(at) ?? (bot === REPLIES ? marks.get(m.text) : undefined) ?? {}, id = toId ?? (to !== undefined ? idOf.get(to) : undefined);
    given.set(at, m);
    return { ...m, message: m.id, ...said, ...(own.has(at) ? { ownReactions: own.get(at)! } : {}), ...(id !== undefined ? { replyTo: id } : {}) };
  };
  // What waits behind the bell: answered on its page, it is gone from the list.
  const waiting = [...SAMPLE_CARDS], views = new Set<(v: MossView) => void>(), frames = new Set<(f: PictureFrameView) => void>(), heights = new Set<(id: string, height: number, place?: "box" | "bell") => void>();
  const secrets = [{ request: "dc17303e-9097-4657-b9b5-e428853bf249", bot: "marlow", name: "OPENAI_API_KEY", purpose: "Marlow wants to use your OpenAI key to make pictures.", replacing: false }];
  const withCards = (v: MossView): MossView => ({ ...v, secretPrompts: [...secrets], cards: waiting.map((c) => ({ id: c.id, bot: c.bot, kind: "permission", place: "conversation", title: c.title })) });
  engine.onView((v) => { for (const fn of views) fn(withCards(v)); });
  return {
    view: async () => withCards(engine.view()), onView: (fn) => { views.add(fn); return () => views.delete(fn); }, showing: () => {}, pendingShow: async () => undefined, onShow: none,
    conversation: async (bot, before) => { const page = await engine.conversation(bot, before); return "messages" in page ? { ...page, messages: page.messages.map((m) => marked(bot, m)) } : page; }, onMessage: (fn) => { listening.add(fn); const off = engine.onMessage((bot, m) => fn(bot, marked(bot, m))); return () => { listening.delete(fn); off(); }; }, onConversationReset: (fn) => engine.onConversationReset(fn),
    copyOf,
    handFile: async (bot, file) => { const item = keep(file); for (const fn of handed) fn(bot, [item]); },
    onHanded: (fn) => { handed.add(fn); return () => handed.delete(fn); },
    libraryPreview: async (id) => { const picture = drawn.get(id); return picture === undefined ? {} : { picture }; },
    // A copy in the mockup's temporary folder opens, in whatever app this computer opens such a file with.
    openShown: async (file, action) => { const path = await copyOf(file); return { ok: await Bun.spawn(["open", ...(action === "reveal" ? ["-R"] : []), path]).exited === 0 }; },
    react: async (bot, message, emoji, piece = "0") => {
      const at = `${bot}/${message}`, { [piece]: _was, ...rest } = own.get(at) ?? {}, m = given.get(at);
      own.set(at, emoji === null ? rest : { ...rest, [piece]: emoji });
      if (m !== undefined) for (const fn of listening) fn(bot, marked(bot, m));
      return { ok: true };
    },
    send: async (bot, text, images, files, about, replyTo, on) => {
      if (replyTo !== undefined) coming.push({ bot, text, mark: { toId: replyTo, ...(on !== undefined ? { replyOn: { ...on, message: replyTo } } : {}) } });
      const those = (ids: readonly string[] | undefined) => (ids ?? []).flatMap((id) => attached.get(id) ?? []);
      const along = about === undefined ? undefined : attached.get(keep(about).id);
      const pictures = [...those(images), ...(along !== undefined && about!.kind === "image" ? [along] : [])], papers = [...those(files), ...(along !== undefined && about!.kind === "file" ? [along] : [])];
      if (pictures.length + papers.length > 0) {
        fake.say(bot, { type: "user_message", text, clientName: "MOSS", ...(pictures.length > 0 ? { images: pictures } : {}), ...(papers.length > 0 ? { files: papers } : {}) });
        void answerSoon(bot);
        return { ok: true };
      }
      const sent = await engine.send(bot, text, crypto.randomUUID());
      if (sent.ok) void (replyTo !== undefined ? answerInThread(bot) : answerSoon(bot));
      return sent;
    },
    // The plus attaches the same samples each time.
    pickAttachments: async () => Promise.all(SAMPLES.map(async ([name, picture, kind]) => {
      const id = crypto.randomUUID(), preview = await small(picture);
      attached.set(id, { path: `/sample/${name}`, preview });
      return { id, name, kind, preview: `data:image/jpeg;base64,${preview}` };
    })), dropAttachments: async (dropped) => dropped.map((f) => {
      const id = crypto.randomUUID();
      attached.set(id, { path: `/sample/${f.name}` });
      return { id, name: f.name, kind: "file" as const };
    }), releaseAttachments: (ids) => { for (const id of ids) attached.delete(id); },
    createBot: (name, model, face, effort, instructions) => engine.createBot(name, model, face, effort, instructions),
    markRead: (bot) => engine.markRead(bot, Date.now()), placeBot: (bot, to) => engine.placeBot(bot, to), pinBot: (bot, pinned) => engine.pinBot(bot, pinned),
    routines: async (bot) => { const own = await engine.routines(bot); return "waiting" in own ? own : { away: [], rows: [...(own.rows.length > 0 ? own.rows : sampleRoutines(bot)), ...(made.get(bot) ?? []).map((m) => m.row)] }; },
    routineStarts: async () => sampleStarts("google", "mac-calendar"),
    connectPart: async () => ({ ok: false, why: "The mockup connects nothing." }),
    createRoutine: async (bot, r) => {
      const all = made.get(bot) ?? [], start = r.trigger === undefined ? undefined : sampleStarts().find((s) => s.type === r.trigger.type)!, id = `${bot}-made-${all.length}`;
      const row: RoutineRow = { id, name: r.name, ...(r.schedule === undefined ? { schedule: start!.title } : { schedule: scheduleWords(r.schedule), scheduleSpec: r.schedule }), paused: false, state: "active", thread: r.thread ?? "fork" };
      if (start?.type === "webhook") HOOKS.set(id, { url: `https://hooks.example.com/t0sample/${id}` }); else if (start !== undefined) WAITS.set(id, { ...start, fields: r.trigger!.fields });
      made.set(bot, [...all, { row, text: r.instructions }]);
      return { ok: true, routine: row };
    },
    routineInstructions: async (bot, id) => madeOf(bot, id) !== undefined ? { text: madeOf(bot, id)!.text, ...(WAITS.has(id) ? { trigger: WAITS.get(id)! } : {}), ...(HOOKS.has(id) ? { webhook: HOOKS.get(id)! } : {}) } : sampleRoutines(bot).some((r) => r.id === id) ? { text: changed.get(id)?.text ?? "Do it, then tell me in one line how it went.", ...(WAITS.has(id) ? { trigger: WAITS.get(id)! } : {}), ...(HOOKS.has(id) ? { webhook: HOOKS.get(id)! } : {}) } : engine.routineInstructions(bot, id),
    runRoutine: async (id) => Object.keys(ROUTINES).some((bot) => id.startsWith(`${bot}-`)) ? { ok: true } : engine.runRoutine(id),
    editRoutine: async (bot, id, patch) => {
      const own = madeOf(bot, id);
      if (own !== undefined) {
        const waits = WAITS.get(id);
        if (waits !== undefined && patch.trigger !== undefined) WAITS.set(id, { ...waits, fields: { ...waits.fields, ...patch.trigger.fields } });
        own.row = { ...own.row, ...(patch.thread !== undefined ? { thread: patch.thread } : {}), ...(patch.name !== undefined ? { name: patch.name } : {}), ...(patch.schedule !== undefined ? { scheduleSpec: patch.schedule, schedule: scheduleWords(patch.schedule) } : {}), ...(patch.paused !== undefined ? { paused: patch.paused, state: patch.paused ? "paused" : "active" } : {}) };
        own.text = patch.instructions ?? own.text;
        return { ok: true, routine: own.row };
      }
      if (!sampleRoutines(bot).some((r) => r.id === id)) return engine.editRoutine(bot, id, patch);
      const waits = WAITS.get(id);
      if (waits !== undefined && patch.trigger !== undefined) WAITS.set(id, { ...waits, fields: { ...waits.fields, ...patch.trigger.fields } });
      changed.set(id, { ...changed.get(id), ...(patch.paused !== undefined ? { paused: patch.paused } : {}), ...(patch.name !== undefined ? { name: patch.name } : {}), ...(patch.schedule !== undefined ? { spec: patch.schedule } : {}), ...(patch.instructions !== undefined ? { text: patch.instructions } : {}), ...(patch.thread !== undefined ? { thread: patch.thread } : {}) });
      return { ok: true, routine: sampleRoutines(bot).find((r) => r.id === id)! };
    },
    // (Nothing is copied here: there is no key.)
    copyRoutineAddress: async () => ({ ok: true }),
    removeRoutine: async (bot, id) => {
      if (madeOf(bot, id) !== undefined) made.set(bot, made.get(bot)!.filter((m) => m.row.id !== id));
      else if (sampleRoutines(bot).some((r) => r.id === id)) removed.add(id);
      else return engine.removeRoutine(bot, id);
      return { ok: true };
    },
    memory: async (bot) => remembers(bot).map(([path, text], i) => ({ path, size: text.length, modifiedAt: Date.now() - (i * 50 + 1) * 3_600_000 })), memoryFile: async (bot, path) => ({ text: remembers(bot).find(([p]) => p === path)?.[1] ?? "" }),
    pictures: async (bot) => [{ id: `screen-${bot}`, publisher: "moss/browser", publisherName: "Browser", width: 800, height: 540, screen: false }], openPicture: async (id) => { const url = `data:image/jpeg;base64,${await small("screen")}`; for (const fn of frames) fn({ id, seq: 1, url }); return true; }, closePicture: () => undefined, onPictureFrame: (fn) => { frames.add(fn); return () => frames.delete(fn); },
    cardFrame: async (id, place) => `/card/${id}${place === undefined ? "" : `?${place}`}`, onCardHeight: (fn) => { heights.add(fn); return () => heights.delete(fn); },
    cardSaid: (id: string, what: string, words: string) => {
      if (what === "height") { const [height, place] = words.split(" "); for (const fn of heights) fn(id, Number(height), place === "box" || place === "bell" ? place : undefined); }
      else { const i = waiting.findIndex((c) => c.id === id); if (i >= 0) waiting.splice(i, 1); for (const fn of views) fn(withCards(engine.view())); }
    }, onCardSaid: none, talk: () => {}, pictureInput: () => {},
    plugins: () => engine.plugins(), setAvailability: (server, tool, to) => engine.setAvailability(server, tool, to), setPermission: (server, tool, to) => engine.setPermission(server, tool, to), addPlugin: async () => ({ ok: false, why: "The mockup adds no plugins." }),
    settings: () => engine.settings(), settingsCall: async (method, params) => method.startsWith("library.") ? { ok: true, value: await library(method, params as Record<string, unknown>) } : engine.settingsCall(method, settingsParams(method, params)), botSettings: (bot) => engine.botSettings(bot), setBotSetting: (bot, plugin, key, value) => engine.setBotSetting(bot, plugin, key, value),
    retryEngine: async () => {}, installUpdate: async () => true, appearance: () => engine.appearance(), setAppearance: (theme) => engine.setAppearance(theme), appIcon: async () => "auto", setAppIcon: async () => true,
    notifications: () => engine.notifications(), setNotification: (key, on) => engine.setNotification(key, on), setLevel: (computer, level) => engine.setLevel(computer, level), setAttachMode: (mode) => engine.setAttachMode(mode), setBotLan: (bot, on) => engine.setBotLan(bot, on), setBotToolType: (bot, value) => engine.setBotToolType(bot, value),
    submitSecret: async (request, value) => { await Bun.sleep(400); const i = secrets.findIndex((s) => s.request === request), one = secrets[i]; if (one === undefined) return false; secrets.splice(i, 1); const v = withCards(engine.view()); for (const fn of views) fn(v); if (value !== null) { for (const fn of listening) fn(one.bot, { id: request, from: "note", text: one.name, savedSecret: one.name, at: Date.now() }); void answerSoon(one.bot); } return true; }, pairBegin: async () => ({ ok: false, why: "The mockup pairs nothing." }), pairJoin: async () => ({ ok: false, why: "The mockup pairs nothing." }), pairCancel: async () => true, removeDevice: async () => false,
    signIn: async () => ({ ok: false, why: "The mockup signs in nowhere." }), signOut: async () => false, accountSignIn: async () => ({ ok: false, why: "The mockup signs in nowhere." }), accountSignOut: async () => ({ ok: false, why: "The mockup signs in nowhere." }),
    botRecord: (id) => engine.botRecord(id), botInstructions: (id) => engine.botInstructions(id), editBot: (id, patch) => engine.editBot(id, patch), archiveBot: (id) => engine.archiveBot(id), archivedBots: () => engine.archivedBots(), restoreBot: (id) => engine.restoreBot(id),
    deleteBot: async () => false, deleteConversation: async () => false, deleteAccount: async () => false, eraseEverything: async () => false,
    retry: (bot) => engine.retry(bot), stop: async (bot) => { const said = await engine.stop(bot); quiet(bot); return said; }, answer: async (bot, call, answers, notes) => { const r = await engine.answerQuestion(bot, call, answers, notes); if (r.ok) void answerSoon(bot); return r; }, skipQuestion: (bot, call) => engine.answerQuestion(bot, call, {}, undefined, true),
    showPlaces: async () => true, openLink: async () => true, codingSessions: (ids) => engine.codingSessions(ids), botAgents: (bot) => engine.botAgents(bot), openCodingSession: async () => false,
    models: () => engine.models(), setup: () => engine.setup(), setupProviders: () => engine.setupProviders(), openTerms: async () => false, setDefaultModel: (model) => engine.setDefaultModel(model), skipSetup: () => engine.skipSetup(),
    sandbox: () => engine.sandbox(), setUpSandbox: () => engine.sandbox(), screenGrants: () => engine.screenGrants(), askScreenGrants: () => engine.screenGrants(), cliPath: () => engine.cliPath(), setCliPath: () => engine.cliPath(),
    version: () => engine.version(), relay: () => engine.relay(), setRelay: (choice) => engine.setRelay(choice), noticesSeen: (id) => engine.noticesSeen(id), noticesDismiss: (id) => engine.noticesDismiss(id),
    reviewFolder: (id) => engine.reviewFolder(id),
  };
}
