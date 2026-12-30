// pictures.yml, scenes=real-day, systems=mac or others. Only the provider and the outside world
// are scripted. The observer reads the engine alongside the UI, never performs the user's writes.
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { answersTo } from "../../../scripts/acceptance/fake-anthropic";
import { FAKE_PUBLIC_SITE } from "../../../scripts/acceptance/fake-exa";
import type { MossWindow } from "../../../scripts/acceptance/moss-step";
import { dayHome, until } from "./day-home";

const box = "[data-composer] textarea";
const js = JSON.stringify;
const has = (sel: string) => "!!document.querySelector(" + js(sel) + ")";
const contains = (sel: string, text: string) => "[...document.querySelectorAll(" + js(sel) + ")].some(e => e.textContent.includes(" + js(text) + "))";
const call = (tool: string, input: object) => "ACCEPTANCE-CALL " + tool + " " + js(input);
type Event = { type: string; text?: string; seq: number; replyTo?: { thread: string }; message?: string; greeting?: boolean; images?: { file?: string }[]; files?: { file?: string }[]; stopReason?: string; code?: string };
type Bot = { id: string; name: string; mainSession: string; face?: { shape?: string }; model?: string; effort?: string };

// A trigger check can fail before it ever creates a routine. Report the stage without printing
// a tool result (a webhook result can hold its address) or treating an unsuccessful call as a pass.
function routineFailure(text: string): string {
  const causes = [
    "no trigger", "trigger's type", "wasn't created", "not running", "not installed", "not found", "plugin",
    "timed out", "timeout", "permission", "stopped", "not available", "not supported", "not allowed", "refused",
    "can't be watched", "couldn't be reached", "isn't the address", "gave no text", "browser", "answered 4", "network",
    "invalid", "fields", "schema", "no such file", "exists already", "couldn't be written", "write", "folder",
    "crashed", "worker", "heartbeat", "not a function", "start failed", "exited", "pipe", "module", "spawn", "cannot find",
    "outside", "absolute", "verified", "path", "import", "bundle", "changed", "entry", "enoent", "eacces", "eperm",
  ];
  return causes.filter(word => text.toLowerCase().includes(word)).join(", ") || "unclassified refusal";
}

export async function realDay(app: string, electron: string, pictures: string) {
  const home = dayHome(app, electron, pictures);
  const records = async () => (await home.client.request<{ bots: Bot[] }>("bot.records")).bots;
  const events = async (id: string) => (await home.client.request<{ events: Event[] }>("bot.conversation", { id, limit: 200 })).events;
  const card = async (bot: string) => {
    const session = (await records()).find(b => b.id === bot)?.mainSession;
    return (await home.client.request<{ cards: { id: string; bot?: string; session?: string }[] }>("card.list")).cards.find(c => c.bot === bot || (session && c.session === session));
  };
  let passed = 0, tried = 0, w: MossWindow;
  const shot = async (name: string) => {
    if (await w.eval(has("input[type=password], [data-pair-code], [data-setup-step], [data-card]"))) throw new Error("Private fields in view");
    const { data } = await w.cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png" }, await w.main());
    writeFileSync(join(pictures, "day-" + name + "-usual.png"), Buffer.from(data, "base64"));
  };
  const row = async (did: string, expected: string, check: () => Promise<string>) => {
    const n = ++tried;
    console.log("Day " + n + " · did " + did + " / expected " + expected);
    try {
      const observed = await check();
      console.log("Day " + n + " · happened " + observed);
      passed++;
      return true;
    } catch (e) {
      // Only our own wait descriptions, never a provider response, credential, card contents or a page dump.
      const why = e instanceof Error && /^(Did not see |the press on \[data-bot-row=|[A-Za-z]+\.\w+: no answer$)/.test(e.message) ? e.message.split("\n")[0] : "action failed";
      console.error("Day " + n + " · happened FAIL · " + why);
      const id = await w.eval<string>("document.querySelector('[data-bot-row][aria-current=true]')?.dataset.botRow").catch(() => undefined);
      home.diagnose(id ? (await records().catch(() => [])).find(b => b.id === id) : undefined);
      if (id) {
        const page = await events(id).catch(() => []);
        console.log("Day · latest events", page.slice(-8).map(e => [e.type, e.code, e.stopReason].filter(s => s && /^[a-z_]+$/.test(s)).join("/")).join(","));
      }
      // The failed row stays red. Close its sheet before trying a different part of the window.
      for (const sel of [".finder .finder__done", ".bot-look .finder__done", "[data-bot-panel-close]", ".settings-layer .cl-settings__close"]) {
        if (await w.eval(has(sel)).catch(() => false)) await w.click(sel).catch(() => {});
      }
      if (await w.eval(has(".thread")).catch(() => false)) await key("Escape", 27);
      return false;
    }
  };
  const open = async (id: string, name: string) => {
    await w.click('[data-bot-row="' + id + '"]');
    await w.waitFor(name + " open", has('main[aria-label="' + name + "'s conversation" + '"]'));
  };
  const send = async (text: string) => {
    await w.type(box, text);
    await w.click("button.send");
    await w.waitFor("message accepted", "!document.querySelector('[data-composer] textarea')?.value && (" + has(".composer [data-card]") + " || " + contains("[data-bubble=user]", text) + ")");
  };
  const said = (text: string) => w.waitFor("a reply with the expected words", contains("[data-bubble=bot]", text), 60_000);
  const key = async (key: string, n: number) => {
    for (const type of ["rawKeyDown", "keyUp"]) await w.cdp.send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: n }, await w.main());
  };
  const side = async (label: string) => {
    if (await w.eval(has('button[aria-label="Open the sidebar"]'))) await w.click('button[aria-label="Open the sidebar"]');
    const sel = '.side__rail button[aria-label="' + label + '"]';
    await w.waitFor("sidebar", "document.querySelector('.side')?.inert === false");
    if (!await w.eval(has(sel + '[aria-pressed=true]'))) await w.click(sel);
  };
  const closeSide = async () => { if (await w.eval(has('button[aria-label="Close the sidebar"]'))) await w.click('button[aria-label="Close the sidebar"]'); };
  try {
    console.log("Day · building the bundled model plugins and starting the engine");
    await home.build();
    await home.boot();
    w = await home.open();
    if (!await row("Open MOSS on a new home and choose I’m new", "welcome, then providers", async () => {
      await w.waitFor("welcome", has("[data-setup-step=welcome] .day-art"), 60_000);
      await w.click("[data-setup=begin]");
      await w.waitFor("provider choices", has("[data-setup-provider]"), 60_000);
      return "Welcome gave way to the provider list";
    })) return;
    if (!await row("Add the runner’s provider in MOSS", "one provider and a selected model", async () => {
      const provider = '[data-setup-provider="moss/model-anthropic"]';
      if (!await w.eval(has(provider))) await w.click("[data-more-providers]");
      if (!await w.eval(has(provider + " [data-key-field]"))) await w.click(provider + " .setup__provider-head");
      if (await w.eval(has(provider + " [data-setup-terms]"))) await w.click(provider + " [data-setup-terms]");
      await w.type(provider + " [data-key-field]", home.key);
      await w.click(provider + " .ma2-key__do button", "Save");
      await w.waitFor("provider ready", has('[data-setup-ready="1"]'));
      await w.click("[data-setup=next]");
      await w.waitFor("chosen default", has("[data-setup-default]"));
      return "One provider ready and the model step showed its default";
    })) return;
    if (!await row("Start chatting", "the default bot opens", async () => {
      await w.click("[data-setup=next]");
      await w.waitFor("the bot’s look", has("[data-setup-step=face] [data-setup=start]:enabled"));
      await w.click("[data-setup=start]");
      await w.waitFor("first conversation", "!" + has("[data-setup-step]") + " && " + has('[aria-label="Message MOSS"]'));
      return "MOSS opened with a message field";
    })) return;
    for (const name of ["Kite", "Fern", "Brook"]) {
      const made = await row("Make " + name + " with +", "a new conversation and a first message without a prompt", async () => {
        await w.click('button[aria-label="New bot"]');
        await w.type(".new-bot input", name);
        await w.waitFor("a model offered", has("[data-new-bot-model] option"));
        await w.click("[data-make-bot]:enabled");
        await w.waitFor(name + " selected", has('textarea[aria-label="Message ' + name + '"]'));
        const first = await until(name + " starting by itself", 60_000, async () => {
          const log = await events(name.toLowerCase());
          if (log.some(e => e.type === "turn_completed" && e.stopReason === "error")) throw new Error("Did not see a successful first turn");
          return log.find(e => e.type === "assistant_message" && !e.greeting && e.text);
        });
        await said(first.text!);
        return name + " spoke first";
      });
      if (!made && !home.fake.requests.length) {
        // Distinguish an unavailable runtime from a bot that didn't start on its own.
        const reached = await row("Send a greeting by hand", "the provider receives the turn", async () => {
          await send("Good morning");
          await until("a provider request", 30_000, async () => {
            if (home.fake.requests.some(r => r.lastUserText.includes("Good morning"))) return true;
            if ((await events(name.toLowerCase())).some(e => e.type === "turn_completed" && e.stopReason === "error")) throw new Error("Did not see a request before the turn failed");
            return undefined;
          });
          return "The provider received the greeting";
        });
        if (!reached) { console.error("Day · remaining steps blocked by engine startup"); return; }
      }
    }
    await row("Switch between four faces", "each draft stays with its bot", async () => {
      await w.waitFor("four faces", "document.querySelectorAll('[data-bot-row]').length === 4");
      await open("fern", "Fern");
      await w.type(box, "Save this for the afternoon.");
      await open("kite", "Kite");
      await w.waitFor("Kite’s own empty box", "document.querySelector('textarea')?.value === ''");
      await open("fern", "Fern");
      await w.waitFor("Fern’s own draft", "document.querySelector('textarea')?.value === 'Save this for the afternoon.'");
      await shot("draft");
      return "Four faces, Fern’s draft back and Kite’s box empty";
    });
    const first = "When does the train leave?", reply = "The train leaves at nine.", follow = "Which platform?", answer = "Platform seven.";
    answersTo(first, reply, "Train");
    answersTo(follow, answer, "Platform");
    await row("Ask Kite about the train", "a single short reply", async () => {
      await open("kite", "Kite");
      await send(first);
      await said(reply);
      await w.waitFor("the completed reply", "!document.querySelector('[data-stop]') && !document.querySelector('[data-message*=coming]')");
      await shot("chat");
      return "Kite said " + reply;
    });
    await row("Right-click the train bubble, choose Reply and ask about the platform", "three messages in the thread with no tool activity", async () => {
      const s = await w.main();
      const p = await until("the train bubble", 10_000, () => w.cdp.centerOf(s, "[data-bubble=bot]", reply));
      for (const type of ["mousePressed", "mouseReleased"]) await w.cdp.send("Input.dispatchMouseEvent", { type, ...p, button: "right", buttons: type === "mousePressed" ? 2 : 0, clickCount: 1 }, s);
      await w.click(".held__menu button", "Reply");
      await w.waitFor("reply field", has("[data-composer][data-answers] textarea"));
      await send(follow);
      await w.waitFor("reply in the same thread", contains(".thread [data-bubble=bot]", answer), 60_000);
      const log = await events("kite"), root = log.find(e => e.type === "assistant_message" && e.text === reply)?.message;
      if (!root || ![follow, answer].every(t => log.some(e => e.text === t && e.replyTo?.thread === root))) throw new Error("Did not see both replies linked in the log");
      await w.waitFor("three bubbles only", "document.querySelectorAll('.thread [data-bubble]').length === 3 && !/MessagePerson|tool_use|tool_result/.test(document.querySelector('.thread').innerText)");
      await shot("thread");
      const { nodes } = await w.cdp.send<{ nodes: { ignored: boolean; role?: { value: string }; name?: { value: string } }[] }>("Accessibility.getFullAXTree", {}, s);
      const accessible = (role: string, name: string) => nodes.filter(n => !n.ignored && n.role?.value === role && n.name?.value === name).length;
      if (accessible("dialog", "Thread") !== 1 || accessible("log", "Replies") !== 1 || accessible("StaticText", answer) !== 1 || accessible("textbox", "Message Kite") !== 1) {
        throw new Error("Did not see one thread, reply log, answer and message field in the accessibility tree");
      }
      await key("Escape", 27);
      await w.waitFor("thread closed", "!document.querySelector('.thread')");
      await w.click(".said-quote", reply);
      await w.waitFor("reopened thread", contains(".thread", answer));
      await key("Escape", 27);
      return "Both answers linked to the train, three bubbles when opened again";
    });
    await row("Find the platform in search", "the right bot and message", async () => {
      await open("brook", "Brook");
      await w.click("[data-find-open]");
      await w.type(".finder input", "Platform seven");
      await w.click('[data-find^="kite/"]');
      await w.waitFor("Kite’s answer after search", has('[aria-label="Message Kite"]') + " && " + contains("[data-bubble=bot]", answer));
      return "The match opened Kite on the platform answer";
    });
    await row("Press the microphone with no voice set up", "an explanation, no stuck recording", async () => {
      await open("brook", "Brook");
      await w.click("[data-talk]");
      await w.waitFor("voice explanation", "!!document.querySelector('.composer__why')?.textContent && " + has('[data-talk][aria-pressed=false]'));
      return "The mic released and a reason appeared";
    });
    await row("Send three messages while the provider is slow", "all three once in order and a final reply", async () => {
      await open("brook", "Brook");
      const batch = ["ACCEPTANCE-SLOW-SILENT", "ACCEPTANCE-TAG-LUNCH", "ACCEPTANCE-TAG-COFFEE"];
      await send(batch[0]!);
      await until("the provider holding the first request", 45_000, () => home.fake.requests.find(r => r.answered === "slow"));
      await send(batch[1]!);
      await send(batch[2]!);
      await said("ACCEPTANCE-REPLY-OK " + batch[2]);
      const seen = (await events("brook")).filter(e => e.type === "user_message" && batch.includes(e.text!)).map(e => e.text);
      if (js(seen) !== js(batch)) throw new Error("Did not see three ordered messages");
      return "Three user records in order, and a reply to the last";
    });
    await row("Read a long streamed answer", "the last line appears once", async () => {
      await send("ACCEPTANCE-STREAM");
      await said("ACCEPTANCE-STREAM-DONE");
      await w.waitFor("a single completed answer", "document.querySelector('.messages').textContent.split('ACCEPTANCE-STREAM-DONE').length === 2 && !document.querySelector('[data-message*=coming]')");
      return "One end of the stream, no unfinished bubble";
    });
    await row("Send into a provider refusal and write again after recovery", "the card says why, and the next message clears it", async () => {
      await send("ACCEPTANCE-FAIL-DAY");
      await w.waitFor("the card", has("[data-failed]"), 60_000);
      home.fake.heal("DAY");
      await send("ACCEPTANCE-FAIL-DAY");
      await said("ACCEPTANCE-REPLY-OK ACCEPTANCE-FAIL-DAY");
      await w.waitFor("the card gone", "!document.querySelector('[data-failed]')");
      return "The next message was answered and the card is gone";
    });
    const photo = join(home.user, "Badge.png"), file = join(home.user, "Travel.txt");
    copyFileSync(join(app, "build/icons/256x256.png"), photo);
    writeFileSync(file, "Train to the coast");
    await row("Drop eight pictures and a note, then send", "all arrive and the sent pictures have previews", async () => {
      await open("fern", "Fern");
      const session = await w.main(), at = await until("the message box", 10_000, () => w.cdp.centerOf(session, "[data-composer]"));
      const photos = Array.from({ length: 8 }, (_, i) => { const p = join(home.user, "Badge-" + i + ".png"); copyFileSync(photo, p); return p; });
      for (const type of ["dragEnter", "dragOver", "drop"]) await w.cdp.send("Input.dispatchDragEvent", { type, ...at, data: { items: [], files: [...photos, file], dragOperationsMask: 1 } }, session);
      await w.waitFor("eight pictures and the file", "document.querySelectorAll('.staged__item').length === 9 && document.querySelectorAll('.staged img').length === 8");
      await shot("attached");
      await send("Can you check the travel note?");
      await until("the provider given all nine files", 60_000, () => home.fake.requests.find(r => r.lastUserText.includes("travel note") && r.lastUserText.includes("[File #") && photos.every((_, i) => r.lastUserText.includes("[Image #" + (i + 1)))));
      await w.waitFor("all sent thumbnails", "document.querySelectorAll('.bubble-row--user [data-attachment=image] img').length === 8 && " + has(".bubble-row--user [data-attachment=file]"));
      await shot("previews");
      return "Eight picture paths and a note reached the provider, with eight thumbnails in the conversation";
    });
    await row("Ask for the picture and note back and open Library", "both files in the reply and the note in Library", async () => {
      const sent = (await events("fern")).find(e => e.type === "user_message" && e.text?.includes("Can you check the travel note?"));
      const pictureId = sent?.images?.[0]?.file, noteId = sent?.files?.[0]?.file;
      if (!pictureId || !noteId) throw new Error("The picture and note did not both get library ids");
      await send(call("MessagePerson", { body: "Here they are.", attachmentIds: [pictureId, noteId] }));
      await w.waitFor("two returned files", "document.querySelectorAll('.bubble-row--bot .reply-files button').length >= 2");
      await side("Library");
      await w.waitFor("the note kept", contains(".library", "Travel"));
      return "Two reply attachments and the library entry";
    });
    await closeSide();
    await row("Leave Kite’s question open and ask Fern to write a note", "each bot keeps its own request", async () => {
      await open("kite", "Kite");
      await send(call("AskUserQuestion", { questions: [{ question: "Which train?", header: "Train", multiSelect: false, options: [{ label: "Morning", description: "At nine" }, { label: "Evening", description: "At six" }] }] }));
      await w.waitFor("Kite’s question", has("[data-question-state=pending]"));
      await open("fern", "Fern");
      await send("ACCEPTANCE-WRITE");
      const permission = await until("Fern’s card", 60_000, () => card("fern"));
      await w.waitFor("Fern’s sealed card", has("iframe[data-card-frame]"));
      await open("kite", "Kite");
      await w.waitFor("Kite’s question still open", has("[data-question-state=pending]"));
      await w.click(".bell > button");
      await w.waitFor("notifications", has(".bell__list"));
      if (process.platform === "darwin") await w.waitFor("Fern behind the bell", has('.notification__line[aria-label^="Fern:"]'));
      await w.click(".bell > button");
      await w.click("[data-question-state=pending] .ask__option", "Morning");
      await w.waitFor("Kite’s question answered", "!document.querySelector('[data-question-state=pending]')");
      if ((await card("fern"))?.id !== permission.id) throw new Error("Did not see the original permission after the other answer");
      await open("fern", "Fern");
      await w.pressApprove(permission.id);
      await until("the card resolved", 20_000, async () => !(await card("fern")) || undefined);
      return "The bell opened, Morning answered Kite only, and the original permission was accepted on Fern";
    });
    await row("Ask Fern to tell Brook about the train", "the other bot gets the handoff privately", async () => {
      await open("fern", "Fern");
      const start = home.fake.requests.length;
      await send(call("SendMessage", { to: "brook", message: "Our private handoff is lavender" }));
      // The public conversation omits bot-to-bot inputs. Observe both ends at the provider:
      // the sender's delivery receipt, then the recipient's own input with the sender named.
      await until("the message at Brook", 60_000, () => {
        const turns = home.fake.requests.slice(start);
        const sent = turns.some(r => !r.toolResult?.isError && r.toolResult?.text.includes("Sent to Brook"));
        return sent && turns.some(r => r.lastUserText.includes("from-bot") && r.lastUserText.includes("fern") && r.lastUserText.includes("lavender")) || undefined;
      });
      await open("brook", "Brook");
      await said("ACCEPTANCE-FAIL-DAY");
      if ((await events("brook")).some(e => e.type === "bot_message" && e.text?.includes("lavender")) || await w.eval(contains(".messages", "lavender"))) throw new Error("Did not see the handoff kept private");
      return "Brook received the handoff, which was absent from the chat";
    });
    for (const [kind, name, trigger] of [
      ["schedule", "Morning train", { schedule: "every 6h" }],
      ["page", "Timetable", { trigger: { type: "page", url: "https://" + FAKE_PUBLIC_SITE + "/article", every: "1h" } }],
      ["webhook", "Arrivals", { trigger: { type: "webhook" } }],
    ] as const) {
      await row("Ask for " + name, "a " + kind + " routine in the sidebar", async () => {
        await open("brook", "Brook");
        const start = home.fake.requests.length;
        await send(call("CreateRoutine", { thread: "new", name, instructions: "Report the train time.", ...trigger }));
        const routine = await until(kind + " trigger saved", 45_000, async () => {
          const list = await home.client.request<{ routines: { id: string; name: string; triggers: { type: string }[] }[] }>("routine.list", { bot: "brook" });
          const found = list.routines.find(r => r.name === name && r.triggers.some(t => t.type === kind));
          const attempts = home.fake.requests.slice(start);
          const called = attempts.findIndex(r => r.toolUse?.endsWith("CreateRoutine") && r.lastUserText.includes(name));
          const refusal = called < 0 ? undefined : attempts.slice(called + 1).find(r => r.toolResult?.isError)?.toolResult;
          if (!found && refusal) throw new Error("Did not see " + kind + " saved (" + routineFailure(refusal.text) + ")");
          return found;
        });
        await side("Routines");
        const sel = '[data-routine="' + routine.id + '"]';
        await w.waitFor("the saved routine", contains(sel, name));
        if (kind === "schedule") {
          await w.click(sel + " [data-routine-run]:enabled");
          await until("a finished run", 90_000, async () => (await home.client.request<{ runs: { outcome: string }[] }>("routine.runs", { id: routine.id })).runs.find(r => r.outcome !== "running" && r.outcome !== "failed"));
          await w.click(sel + " [data-routine-pause]");
          await w.waitFor("paused", has(sel + "[data-paused=true]"));
          await w.click(sel + " [data-routine-resume]");
          await w.waitFor("resumed", has(sel + "[data-paused=false]"));
        }
        return name + " listed with the expected trigger" + (kind === "schedule" ? ", ran, paused and resumed" : " (creation only)");
      });
      await closeSide();
    }
    await row("Ask MOSS for a coding session", "a coding session block", async () => {
      await open("alpha", "MOSS");
      const computer = (await home.client.request<{ computers: { name: string }[] }>("computer.list")).computers[0]!.name;
      mkdirSync(join(home.user, "notes"));
      await send("ACCEPTANCE-AGENT home/" + computer + "/notes");
      const request = await until("a coding session or its approval", 60_000, async () => await w.eval(has(".messages .basic-session")) ? "opened" : (await card("alpha"))?.id);
      if (request !== "opened") await w.pressApprove(request);
      await w.waitFor("a coding session", has(".messages .basic-session"), 60_000);
      return "A session block appeared";
    });
    await row("Change Fern’s face and name", "the saved record matches the new face and name", async () => {
      await open("fern", "Fern");
      await w.click(".conversation__capsule");
      const sel = ".bot-look [data-shape][aria-checked=false]";
      const shape = await w.waitFor<string>("an alternative shape", "document.querySelector('" + sel + "')?.dataset.shape");
      await w.click(sel);
      await until("face saved", 15_000, async () => (await records()).find(b => b.id === "fern" && b.face?.shape === shape));
      await w.type(".bot-look__name", "Fern Green");
      await w.click(".bot-look .finder__done");
      await w.waitFor("changed name", has('textarea[aria-label="Message Fern Green"]'));
      return "The selected shape was saved and the message field says Fern Green";
    });
    await row("Choose another model for Brook", "the chosen model is saved and used", async () => {
      await open("brook", "Brook");
      await w.click('button[aria-label="Open the sidebar"]');
      await w.click(".side__rail .side__last");
      await w.waitFor("the model list", has("[data-model-picker] option:nth-child(3)"));
      // Select a different offered model in the native list. The write is a real press on Save.
      const previous = await w.eval<string>("document.querySelector('[data-model-picker]').value");
      await w.eval(`(() => {
        const e = document.querySelector('[data-model-picker]');
        const next = [...e.options].find(o => o.value !== e.value && o.value.startsWith("anthropic/") && !o.disabled);
        if (!next) return false;
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(e, next.value);
        e.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      })()`);
      const picked = await w.waitFor<string>("new model selected", "(() => { const m = document.querySelector('[data-model-picker]').value; return m !== " + js(previous) + " && m; })()");
      await w.click(".ma2-pick:has([data-model-picker]) button", "Save");
      await until("changed model in the engine", 20_000, async () => (await records()).find(b => b.id === "brook" && b.model === picked));
      await w.click("[data-bot-panel-close]");
      await closeSide();
      const start = home.fake.requests.length;
      await send("ACCEPTANCE-TAG-MODEL");
      await said("ACCEPTANCE-REPLY-OK ACCEPTANCE-TAG-MODEL");
      if (!home.fake.requests.slice(start).some(r => r.model === picked.split("/")[1] && r.lastUserText.includes("ACCEPTANCE-TAG-MODEL"))) throw new Error("Did not see the turn on the chosen model");
      return "Brook answered on the selected model";
    });
    await row("Archive Brook and choose Bring back in Settings", "the face and its conversation come back", async () => {
      await closeSide();
      await open("brook", "Brook");
      await w.click('button[aria-label="Open the sidebar"]');
      await w.click(".side__rail .side__last");
      await w.click('[data-bot-panel] [data-section="archive"]');
      await w.click("[data-archive-bot=brook]");
      await w.waitFor("archived bot gone", "!document.querySelector('[data-bot-row=brook]')");
      await closeSide();
      await w.click("[data-person]");
      await w.click(".nav-item.account");
      await w.click("[data-section=archived]");
      await w.click("[data-archived-bot=brook] .cl-settings__button", "Bring back");
      await w.waitFor("restored face", has("[data-bot-row=brook]"));
      await w.click(".settings-layer .cl-settings__close");
      await open("brook", "Brook");
      await said("ACCEPTANCE-FAIL-DAY");
      return "Bring back restored the face and its earlier answer";
    });
    await row("Change this environment’s approval level in Settings", "the selected level is in effect", async () => {
      await w.click("[data-person]");
      await w.click(".nav-item.account");
      await w.click("[data-section=levels]");
      await w.click('[role=radio][data-value="read-only"]');
      await w.waitFor("read-only selected", has('[data-value="read-only"][aria-checked=true]'));
      await w.click(".settings-layer .cl-settings__close");
      return "Settings marked Read only";
    });
    await row("Quit and reopen MOSS", "four bots and the reply history return", async () => {
      w = await home.open();
      await w.waitFor("four faces after reopening", "document.querySelectorAll('[data-bot-row]').length === 4", 60_000);
      await open("kite", "Kite");
      await said(answer);
      return "All four faces and the platform reply returned";
    });
    await row("Lose the engine while writing, then reconnect", "the draft survives the outage and sends once after reconnect", async () => {
      const text = "Is the train still on time?";
      answersTo(text, "Yes, still on time.", "Timing");
      await w.type(box, text);
      await home.offline();
      await w.waitFor("connection notice", has(".banner"));
      await w.click("button.send");
      await w.waitFor("unsent draft and reason", has(".composer__why") + " && document.querySelector('[data-composer] textarea')?.value === " + js(text));
      await shot("offline");
      await home.boot();
      await w.waitFor("connection restored", "!document.querySelector('.banner')", 60_000);
      await w.click("button.send");
      await said("Yes, still on time.");
      const sent = (await events("kite")).filter(e => e.type === "user_message" && e.text === text);
      if (sent.length !== 1) throw new Error("Did not see exactly one copy after reconnecting");
      return "The draft stayed until a fresh press sent it once";
    });
  } finally {
    console.log("Day · " + passed + "/" + tried + " steps held on " + process.platform);
    await home.close();
    if (passed !== tried || !tried) throw new Error("The day did not finish cleanly");
  }
}
