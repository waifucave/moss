// MOSS Voice's one button in MOSS Code (spec §6.6 "Voice in MOSS Code"), in a real window: a click dictates into the box where the cursor is and sends nothing;
// held, it talks to the session, whose answer is said aloud. The fixture voice (`acceptance-voice`: no key, no network) listens and speaks; the recorder of a test
// build takes a generated clip in place of the microphone (listen-step.ts), so no run opens a device or meets a system question.
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { escape, fail, sleep, toSessionTab, treeDocs, until, type ExampleCtx } from "./example-steps";
import { wholeClip } from "./listen-step";
import { openSettingsSection } from "./window-open";

export const CODE_VOICE_STEP = "the microphone in MOSS Code: a click in a coding session's box dictates, the words appear where the cursor is and nothing is sent, Escape stops it; held, the words are sent to the session and its answer is said aloud; a listener that writes down live has its words shown by the button while they are spoken, on the page a session is started from too, which starts none; Settings, Voice lists who can write it down with what each says of itself, and what the providers without a key need";

const VOICE = "acceptance-voice";
const BUTTON = ".cl-voice-talk:not([data-voice-talk=off]) .cl-voice-talk__button";
/** It, dimmed, where nobody writes it down. */
const DIMMED = ".cl-voice-talk[data-voice-talk=off] .cl-voice-talk__button";
const BOX = ".cl-composer textarea";
/** The page a session is started from. */
const START_BOX = ".cv-start__field";
/** The fixture's other entry writes down live. */
const LIVE = "Run the tests again and tell me which ones fail";
/** What the fixture's `listen` answers for the whole clip: 1.2 s of 16 kHz 16-bit PCM. */
const HEARD = "heard 38400 bytes of pcm16-16k";

export async function codeVoiceStep(ctx: ExampleCtx): Promise<string> {
  const { cdp, rpc } = ctx;
  const done: string[] = [];
  let installed = false, session: string | undefined;
  /** The document that shows `selector`, and the middle of it. */
  const find = async (selector: string): Promise<{ doc: string; x: number; y: number } | undefined> => {
    for (const d of await treeDocs(cdp)) {
      const c = await cdp.centerOf(d.session, selector).catch(() => undefined);
      if (c !== undefined) return { doc: d.session, ...c };
    }
    return undefined;
  };
  const mouse = (at: { doc: string; x: number; y: number }, type: "mousePressed" | "mouseReleased") => cdp.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1, buttons: type === "mousePressed" ? 1 : 0 }, at.doc);
  const says = async (doc: string) => String(await cdp.evaluate(doc, "(() => { const e = document.querySelector('.cl-voice-talk'); return e ? [e.dataset.voiceTalk, e.dataset.voiceMode ?? '', e.innerText].join(' ').trim() : 'no button'; })()").catch(() => "?"));
  const phase = (doc: string, what: string, wanted: string) => until(what, 20_000, async () => ((await says(doc)).startsWith(wanted) ? true : undefined), async () => `the button says "${await says(doc)}"`);
  const field = async (doc: string, box: string) => String(await cdp.evaluate(doc, `document.querySelector('${box}')?.value ?? ''`));
  /** Types `text` into the box and puts the cursor `back` characters before its end. */
  const type = async (box: string, text: string, back: number) => {
    const at = await until(`the box ${box}`, 30_000, () => find(box));
    await cdp.click(at.doc, at.x, at.y);
    await cdp.send("Input.insertText", { text }, at.doc);
    await until("what was typed", 10_000, async () => ((await field(at.doc, box)) === text ? true : undefined), async () => `the box holds ${JSON.stringify(await field(at.doc, box))}`);
    await cdp.evaluate(at.doc, `(() => { const b = document.querySelector('${box}'); b.setSelectionRange(b.value.length - ${back}, b.value.length - ${back}); })()`);
    return at.doc;
  };
  const click = async () => {
    const at = await until("the microphone", 30_000, () => find(BUTTON));
    await mouse(at, "mousePressed");
    await mouse(at, "mouseReleased");
    return at.doc;
  };
  const sent = async (id: string) => (await ctx.history(id)).filter((e) => (e as { type?: unknown }).type === "user_message" && JSON.stringify(e).includes(HEARD)).length;
  const pieces = async () => {
    let n = 0;
    for (const d of await treeDocs(cdp)) n = Math.max(n, Number(await cdp.evaluate(d.session, "document.documentElement.dataset.voicePieces ?? 0").catch(() => 0)));
    return n;
  };
  try {
    const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? fail("computer.list lists no computer");
    const model = (await rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.model ?? fail("Alpha has no model to give the coding session");
    mkdirSync(join(ctx.userHome, "code-voice"), { recursive: true });
    session = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/code-voice`, model }, 60_000)).session;
    await toSessionTab(ctx, session);
    await until("the session's box", 30_000, () => find(BOX));
    // Only a Mac has a listener of its own; elsewhere nobody writes it down yet: the microphone stands dimmed, a press says why, the next opens Settings, Voice.
    if (process.platform !== "darwin") {
      const off = await until("the dimmed microphone", 30_000, () => find(DIMMED));
      await mouse(off, "mousePressed");
      await mouse(off, "mouseReleased");
      await until("why nobody writes it down", 10_000, async () => ((await cdp.evaluate(off.doc, "document.querySelector('.cl-voice-talk__note')?.textContent")) === "Pick who writes down what you say." ? true : undefined), async () => String(await cdp.evaluate(off.doc, "document.querySelector('.cl-voice-talk')?.outerHTML")));
      const go = await until("the way to Settings", 10_000, () => find(".cl-voice-talk__open"));
      await mouse(go, "mousePressed");
      await mouse(go, "mouseReleased");
      await until("Settings at its Voice page", 20_000, async () => { for (const d of await treeDocs(cdp)) if (String(await cdp.evaluate(d.session, "document.querySelector('.cl-settings__sections [aria-current]')?.textContent ?? ''").catch(() => "")).includes("Voice")) return true; return undefined; });
      await escape(cdp);
      await until("Settings closed", 10_000, async () => { for (const d of await treeDocs(cdp)) if ((await cdp.evaluate(d.session, "!!document.querySelector('.cl-settings__sections')").catch(() => false)) === true) return undefined; return true; });
    }

    const r = await rpc.request<{ id: string }>("plugin.install", { source: { from: "folder", path: resolve(import.meta.dir, "fixtures", VOICE) } }, 60_000);
    installed = true;
    await ctx.pressCard(`${r.id}'s OK card`, (c) => c.kind === "plugin-ok" && c.pluginId === VOICE);
    await until(`${VOICE} running`, 30_000, async () => ((await rpc.request<{ plugin: { state: string } }>("plugin.get", { id: VOICE })).plugin.state === "running" ? true : undefined));
    // It listens to coding sessions, and MOSS's own voice, which they answer in, is its tone.
    await rpc.request("plugin.settings.set", { id: "moss/voice", key: "listener", value: `${VOICE}#${VOICE}` });
    for (const [key, value] of [["provider", VOICE], ["voice", "tone"]] as const) await rpc.request("plugin.settings.set", { id: "moss/voice", key, value, bot: "alpha" });
    await toSessionTab(ctx, session);
    await until("the microphone in the session's box", 30_000, () => find(BUTTON));
    done.push(`${process.platform === "darwin" ? "" : "while nobody writes it down the microphone stands dimmed, says why and leads to Settings, Voice; "}with a listener it stands in the session's box`);

    // Dictation: between two words, ended by a second click.
    const doc = await type(BOX, "Before after", 5);
    await click();
    await phase(doc, "the dictation listening", "listening dictate");
    await wholeClip(cdp, doc);
    await click();
    const wanted = `Before ${HEARD} after`;
    await until("the words where the cursor was", 30_000, async () => ((await field(doc, BOX)) === wanted ? true : undefined), async () => `the box holds ${JSON.stringify(await field(doc, BOX))}; the button says "${await says(doc)}"`);
    await phase(doc, "the dictation over", "idle");
    // Again, right after those words, ended by Escape.
    await click();
    await phase(doc, "the second dictation listening", "listening dictate");
    await wholeClip(cdp, doc);
    for (const t of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type: t, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, doc);
    await until("the second words after the first", 30_000, async () => ((await field(doc, BOX)) === `Before ${HEARD} ${HEARD} after` ? true : undefined), async () => `the box holds ${JSON.stringify(await field(doc, BOX))}; the button says "${await says(doc)}"`);
    if ((await sent(session)) !== 0) fail("a dictation was sent");
    done.push(`a click dictated "${wanted}", Escape ended a second one, and nothing was sent`);

    // Held: the words go to the session, and its answer sounds. The long tone, so that its sounding can be seen.
    await rpc.request("plugin.settings.set", { id: "moss/voice", key: "voice", value: "long", bot: "alpha" });
    let spoke = false;
    const before = await pieces();
    const at = await until("the microphone", 30_000, () => find(BUTTON));
    await mouse(at, "mousePressed");
    try {
      await phase(at.doc, "the button listening while it is held", "listening talk");
      await wholeClip(cdp, at.doc);
    } finally {
      await mouse(at, "mouseReleased");
    }
    await until("the words as the person's message in the session", 40_000, async () => ((await sent(session!)) === 1 ? true : undefined), async () => `the button says "${await says(at.doc)}"; app: ${ctx.appLog().split("\n").filter((l) => /send:|voice/i.test(l)).slice(-4).join(" | ").slice(-800)}`);
    await until("the session's answer said aloud", 120_000, async () => {
      if ((await says(at.doc)).startsWith("speaking")) spoke = true;
      return (await pieces()) > before ? true : undefined;
    }, async () => `engine: ${(ctx.daemonLog?.() ?? "").split("\n").filter((l) => /voice/i.test(l)).slice(-5).join(" | ").slice(-900)}`);
    await until("the button's offer to stop the voice, and its end", 30_000, async () => { const s = await says(at.doc); if (s.startsWith("speaking")) spoke = true; return spoke && s.startsWith("idle") ? true : undefined; }, async () => `the button says "${await says(at.doc)}"`);
    if (!(await field(at.doc, BOX)).startsWith("Before ")) fail("talking changed what stood in the box");
    done.push("held, the same words were sent to the session once and its answer was said aloud, the box untouched");

    // Live: the words stand by the button while they are spoken, and in the box once it is over.
    await rpc.request("plugin.settings.set", { id: "moss/voice", key: "listener", value: `${VOICE}#live` });
    const live = await until("the session's box", 30_000, () => find(BOX));
    await cdp.click(live.doc, live.x, live.y);
    await cdp.evaluate(live.doc, `document.querySelector('${BOX}').select()`);
    await cdp.send("Input.insertText", { text: "The build is red." }, live.doc);
    await click();
    const shown = async () => String(await cdp.evaluate(live.doc, "document.querySelector('.cl-voice-talk__words')?.textContent ?? ''").catch(() => ""));
    await until("the words so far by the button", 20_000, async () => ((await shown()).startsWith("Run the tests again and") ? true : undefined), async () => `it shows ${JSON.stringify(await shown())}; the button says "${await says(live.doc)}"`);
    await picture(ctx, "live-words");
    if ((await field(live.doc, BOX)) !== "The build is red.") fail("live words went into the box before they were over");
    await click();
    await until("the words in the box", 30_000, async () => ((await field(live.doc, BOX)) === `The build is red. ${LIVE}.` ? true : undefined), async () => `the box holds ${JSON.stringify(await field(live.doc, BOX))}; the button says "${await says(live.doc)}"`);
    if ((await shown()) !== "") fail("the words still stand by the button after they were written down");
    done.push("from a listener that writes down live, the words stood by the button while they were spoken and in the box after");

    // The page a session is started from: the same, with no session yet.
    const sessions = async () => (await rpc.request<{ sessions: unknown[] }>("session.list", { kinds: ["coding"] })).sessions.length;
    const had = await sessions();
    await until("the sidebar's New session, pressed", 30_000, async () => {
      for (const d of await treeDocs(cdp)) {
        const c = await cdp.evaluate(d.session, "(() => { const e = [...document.querySelectorAll('.cl-sidebar__action')].find((x) => (x.textContent || '').includes('New session')); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()").catch(() => null) as { x: number; y: number } | null;
        if (c !== null) { await cdp.click(d.session, c.x, c.y); return true; }
      }
      return undefined;
    });
    const start = await type(START_BOX, "The build is red.", 0);
    const words = async () => String(await cdp.evaluate(start, "document.querySelector('.cl-voice-talk__words')?.textContent ?? ''").catch(() => ""));
    await click();
    await until("the words so far on the new session page", 20_000, async () => ((await words()).startsWith("Run the tests again and") ? true : undefined), async () => `it shows ${JSON.stringify(await words())}; the button says "${await says(start)}"`);
    await picture(ctx, "live-words-start");
    await click();
    await until("the words in the new session page's box", 30_000, async () => ((await field(start, START_BOX)) === `The build is red. ${LIVE}.` ? true : undefined), async () => `the box holds ${JSON.stringify(await field(start, START_BOX))}; the button says "${await says(start)}"`);
    if ((await sessions()) !== had) fail("dictating on the new session page started a session");
    // The page keeps what was written: emptied, as this row found it.
    await cdp.evaluate(start, `document.querySelector('${START_BOX}').select()`);
    for (const t of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type: t, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, start);
    await until("the new session page's box empty again", 10_000, async () => ((await field(start, START_BOX)) === "" ? true : undefined));
    done.push("on the page a session is started from too, and no session began");

    // Settings, Voice: one a line with its price, its own sentence behind a question mark, the used one marked; the rest can't be picked yet. The run points Google and OpenAI at fakes of its own (`providers.<id>.baseUrl`); the other three have no key.
    await openSettingsSection(ctx, "Voice");
    const page = async () => {
      for (const d of await treeDocs(cdp)) {
        const got = await cdp.evaluate(d.session, "(() => { const g = document.querySelector('.cl-voice-choices'); if (!g) return null; return JSON.stringify({ choices: [...g.querySelectorAll('.cl-voice-choice__pick')].map((r) => [r.firstChild?.textContent ?? '', r.getAttribute('aria-checked') ?? 'false', r.hasAttribute('data-off'), r.parentElement.querySelector('.cl-voice-choice__price').textContent, r.parentElement.querySelector('[data-help-mark] button')?.getAttribute('aria-label') ?? '']), row: g.parentElement.textContent }); })()").catch(() => null);
        if (typeof got === "string") return JSON.parse(got) as { choices: [name: string, picked: string, off: boolean, price: string, more: string][]; row: string };
      }
      return undefined;
    };
    const waiting = ["Fish Audio", "Google", "OpenAI", "OpenRouter", "xAI"];
    const list = await until("Settings, Voice with who writes it down", 60_000, async () => { const p = await page(); return p !== undefined && waiting.every((k) => p.row.includes(k)) ? p : undefined; }, async () => JSON.stringify(await page()));
    await picture(ctx, "listeners");
    if (!list.choices.some(([name, on, off, , more]) => name === "Acceptance live voice" && on === "true" && !off && more === "More about Acceptance live voice")) fail(`the picked one isn't marked, with its sentence behind a question mark: ${JSON.stringify(list.choices)}`);
    if (!waiting.every((k) => list.choices.some(([name, on, off, price, more]) => name === k && on === "false" && off && price.includes("an hour") && more === `More about ${k}`))) fail(`a provider that can't yet isn't shown with its price, or can be picked: ${JSON.stringify(list.choices)}`);
    // A press on one at an address of his own says why; on one without a key goes to where it is entered.
    const pressed = async (name: string) => {
      for (const d of await treeDocs(cdp)) {
        const at = await cdp.evaluate(d.session, `(() => { const b = [...document.querySelectorAll('.cl-voice-choice__pick')].find((x) => x.firstChild?.textContent === ${JSON.stringify(name)}); if (!b) return null; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.left + 4, y: r.top + r.height / 2 }; })()`).catch(() => null) as { x: number; y: number } | null;
        if (at !== null) { await cdp.click(d.session, at.x, at.y); return; }
      }
      fail(`${name} isn't in the list to press`);
    };
    await pressed("OpenAI");
    const why = "OpenAI is set to an address of your own, which MOSS doesn't use for speech.";
    await until("why OpenAI can't be picked", 10_000, async () => ((await page())?.row.includes(why) === true ? true : undefined), async () => JSON.stringify(await page()));
    await pressed("xAI");
    // Its row on the keys' page, marked; there a press of its own opens the app's key dialog.
    const KEY = '[data-item="moss/model-xai#0"][data-marked] [data-key-edit]';
    const key = await until("xAI's row on the keys' page", 20_000, () => find(KEY));
    await sleep(500);
    await picture(ctx, "listeners-key");
    const add = (await find(KEY)) ?? key;
    await cdp.click(add.doc, add.x, add.y);
    const root = await until("the app's key dialog", 20_000, async () => { for (const d of await cdp.documents()) if ((await cdp.evaluate(d.session, "!!document.querySelector('[data-moss-key-field]')").catch(() => false)) === true) return d.session; return undefined; });
    const close = await until("the key dialog's way out", 10_000, () => cdp.centerOf(root, ".moss-page__close"));
    await cdp.click(root, close.x, close.y);
    await openSettingsSection(ctx, "Voice");
    await until("Settings, Voice again, nothing picked anew", 10_000, async () => ((await page())?.choices.some(([name, on]) => name === "Acceptance live voice" && on === "true") === true ? true : undefined), async () => JSON.stringify(await page()));
    await escape(cdp);
    done.push(`Settings, Voice lists ${list.choices.map(([name]) => name).join(", ")}, the picked one marked; a press on one at an address of his own says why, and on one without a key goes to its row on the keys' page, where a press opens the app's key dialog`);

    return done.join("; ");
  } catch (err) {
    return fail(`${err instanceof Error ? err.message : String(err)} (passed before it: ${done.join("; ") || "nothing"})`);
  } finally {
    await rpc.request("plugin.settings.set", { id: "moss/voice", key: "listener", value: null }).catch(() => undefined);
    for (const key of ["provider", "voice"]) await rpc.request("plugin.settings.set", { id: "moss/voice", key, value: null, bot: "alpha" }).catch(() => undefined);
    if (session !== undefined) await rpc.request("session.stop", { id: session }).catch(() => undefined);
    if (installed) {
      const rm = await rpc.request<{ card?: string }>("plugin.remove", { id: VOICE }).catch(() => undefined);
      if (rm?.card !== undefined) await ctx.approveCard(rm.card).catch(() => undefined);
    }
    await toSessionTab(ctx).catch(() => undefined);
  }
}

/** The window as it is now, light and dark, printed into the log for a person to look at (the form `pictures.yml` prints; the first page alone holds the window). */
export async function picture(ctx: ExampleCtx, what: string, part?: { x: number; y: number; width: number; height: number }): Promise<void> {
  const page = ctx.cdp.mainPage();
  if (page === undefined) return;
  try {
    for (const scheme of ctx.setAppearance !== undefined ? (["light", "dark"] as const) : (["light"] as const)) {
      ctx.setAppearance?.(scheme);
      await sleep(1_500);
      const bytes = Buffer.from((await ctx.cdp.send<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality: 85, ...(part === undefined ? {} : { clip: { ...part, scale: 2 } }) }, page)).data, "base64");
      const name = `${what}-${scheme}.jpg`;
      console.error([`@@BEGIN code-voice ${name} ${bytes.length} ${createHash("sha256").update(bytes).digest("hex")}`, ...(bytes.toString("base64").match(/.{1,3000}/g) ?? []).map((l) => `@@D ${l}`), "", `@@END code-voice ${name}`].join("\n"));
    }
  } catch (err) {
    console.error(`the picture of ${what} wasn't taken: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    ctx.setAppearance?.("system");
  }
}
