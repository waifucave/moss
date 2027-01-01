// The click on a system notification, in the `host` unit: the background host shows it, or MOSS Code where no host does, and the click leads to where the thing
// is. No run may show a real notification (nothing may appear on a screen, and no runner lets a program press one): a headless app keeps what the click would do
// (`notify-click` in its MOSS_TEST_SCREEN_FILE), so everything from the click on is the product's own, and the system's hand-over of the click is not.
//
// The first notification is a real one, from a bot's question through the engine and its notifier, and so is the one of a coding session's question
// (`notify/desk-notices.ts`); the others say what the engine would (`app.notify`'s params).
import type { ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Cdp } from "./cdp";
import type { MossClient } from "./client";
import { Doc, type SetupUnitCtx } from "./setup-step";

export const NOTIFICATION_CLICK_STEP = "a click on a system notification: one the background host shows of a bot's question starts MOSS and opens that bot, where the question is answered; with MOSS running at another bot it goes to this one; one about a coding session starts MOSS Code at it, and goes to it from another; a coding session that asks something while another one is shown is told of by its own name, and the click goes to its question; one about a bot that MOSS Code shows goes to MOSS and leaves MOSS Code where it was; one whose session is deleted opens the app where it was; and each is shown by one program. A four-finger tap while a card waits brings the window with that card to the front, at the bot that asks; with none it calls the pill";

export interface NotificationClickCtx extends Pick<SetupUnitCtx, "fail" | "freePort" | "alive" | "readLog"> {
  until<T>(what: string, ms: number, probe: () => Promise<T | undefined> | T | undefined, every?: number, why?: () => string): Promise<T>;
  c: MossClient;
  model: string;
  /** Two coding sessions, the newer second (MOSS Code opens on it by itself). */
  sessions: readonly [string, string];
  /** The seam file and the log of the background host. */
  host: { screen: string; log(): string };
  codeScreen: string;
  launchDir: string;
  connect(port: number): Promise<Cdp>;
  startCodeApp(port: number): { proc: ChildProcess; log: string };
  startMossApp(port: number): { proc: ChildProcess; log: string };
  endChild(proc: ChildProcess): Promise<unknown>;
  approve(card: string): Promise<void>;
  /** Installs the cards fixture (its tool `ask_card` always asks) and says its OK card's id. */
  installAsker(): Promise<string>;
}

export async function notificationClickStep(x: NotificationClickCtx): Promise<string> {
  const { c } = x;
  const apps: { proc: ChildProcess; log: string }[] = [], cdps: Cdp[] = [], done: string[] = [], failed: string[] = [];
  /** One click and what comes of it. A failed one is kept and the next still runs, so the row says every click that is wrong. */
  const part = async (run: () => Promise<string>): Promise<void> => { try { done.push(await run()); } catch (err) { failed.push(err instanceof Error ? err.message : String(err)); } };
  const open = async (app: { proc: ChildProcess; log: string }, port: number, name: string): Promise<Cdp> => {
    apps.push(app);
    const cdp = await x.until(`${name}'s DevTools port`, 120_000, async () => { try { return await x.connect(port); } catch { return x.alive(app.proc) ? undefined : x.fail(`${name} exited: ${x.readLog(app.log).split("\n").slice(-4).join(" | ")}`); } }, 400);
    cdps.push(cdp);
    return cdp;
  };
  const at = new Map<string, number>();
  const seam = (file: string, line: string): void => { const n = (at.get(file) ?? 0) + 1; at.set(file, n); appendFileSync(file, `${n} ${line}\n`); };
  for (const f of [x.host.screen, x.codeScreen]) writeFileSync(f, "");
  const shows = (text: string, id: string): number => text.split("\n").filter((l) => l.includes("notify: ") && l.includes(`(${id})`)).length;
  /** Shown as the engine asks for it, then pressed. */
  const click = async (file: string, log: () => string, id: string, session?: string): Promise<void> => {
    if (session !== undefined) seam(file, `notify ${JSON.stringify({ id, title: "Acceptance", session })}`);
    await x.until(`the notification ${id}`, 60_000, () => (shows(log(), id) > 0 ? true : undefined), 200);
    seam(file, `notify-click ${id}`);
    await x.until(`the press on ${id}`, 20_000, () => (log().includes(`test: notification ${id} pressed`) ? true : undefined), 100);
  };
  /** What a click that did nothing says of itself. */
  const why = (log: string): string => log.split("\n").filter((l) => /notify|host: open|test: |touches: |surface: pill|router: /.test(l)).slice(-8).join(" | ").slice(0, 900);
  const { bot: { id: bramble } } = await c.request<{ bot: { id: string } }>("bot.create", { name: "Bramble", model: x.model });
  const talks = async () => (await c.request<{ bots: { id: string; mainSession: string }[] }>("bot.list", {})).bots;
  const main = await x.until("the bot's conversation", 30_000, async () => (await talks()).find((b) => b.id === bramble)?.mainSession, 300);
  const ask = (session: string, tag: string) => c.request("session.send", { id: session, message: { text: `ACCEPTANCE-CALL AskUserQuestion ${JSON.stringify({ questions: [{ question: "Which colour?", header: "Colour", multiSelect: false, options: [{ label: "Red", description: "Red" }, { label: "Blue", description: "Blue" }] }] })}`, clientMessageId: `notification-click-${tag}` } }, 30_000);
  try {
    // 1. A bot's question with no app open, the host's to say. MOSS isn't running, and opens at its first bot by itself: the click is for another.
    const marker = (program: "moss" | "code") => join(x.launchDir, `open-${program}`);
    const started = async (program: "moss" | "code"): Promise<void> => {
      await x.until(`the engine asked to start ${program === "moss" ? "MOSS" : "MOSS Code"} after the click`, 30_000, () => (existsSync(marker(program)) ? true : undefined), 150, () => why(x.host.log()));
    };
    // 0. A four-finger tap with a card waiting and no app open. The pill, which the tap calls otherwise, stands down for a card.
    const tap = async (says: RegExp, what: string): Promise<void> => {
      const from = x.host.log().length;
      seam(x.host.screen, "tap");
      await x.until(what, 20_000, () => (says.test(x.host.log().slice(from)) ? true : undefined), 100, () => why(x.host.log()));
    };
    await part(async () => {
      await x.until("the host placing its pill", 60_000, () => (/surface: pill bounds/.test(x.host.log()) ? true : undefined), 300);
      // (The idle row before this one keeps the pill on the screen; here it rests, as for everybody. A tap puts away one that is still there.)
      const kept = (await c.request<{ settings: { key: string; value?: unknown }[] }>("plugin.settings.get", { id: "moss/pill" })).settings.some((s) => s.key === "keepOnScreen" && s.value === true);
      const before = x.host.log().length;
      await c.request("plugin.settings.set", { id: "moss/pill", key: "keepOnScreen", value: false });
      if (kept) await x.until("the pill gone to rest", 20_000, () => (/surface: pill put away by its setting/.test(x.host.log().slice(before)) ? true : undefined), 100, () => why(x.host.log()));
      const card = await x.installAsker();
      await x.until("the host hearing of the fixture's card", 30_000, () => (x.host.log().includes(`router: ${card} placed`) ? true : undefined), 200);
      await tap(/a tap of four fingers: the window of the card that waits comes to the front \(MOSS\)/, "the tap going to the card that waits");
      await x.approve(card);
      await x.until("the card answered", 20_000, async () => ((await c.request<{ cards: { id: string }[] }>("card.list")).cards.some((k) => k.id === card) ? undefined : true), 300);
      await tap(/surface: pill summoned[^\n]* by the four-finger tap/, "the pill, called by the tap once no card waits");
      return "a four-finger tap went to the card that waited, and called the pill once it was answered";
    });

    for (const p of ["moss", "code"] as const) rmSync(marker(p), { force: true });
    await ask(main, "bramble");
    const asked = await x.until("the notification of the bot's question", 90_000, () => /notify: [^\n]*\(([^)\n]*question[^)\n]*)\)/.exec(x.host.log())?.[1], 300);
    await part(async () => { await click(x.host.screen, x.host.log, asked); await started("moss"); return `with no app open, the click on ${bramble}'s question (${asked}) started MOSS`; });
    const mossPort = x.freePort();
    const moss = new Doc(x, await open(x.startMossApp(mossPort), mossPort, "MOSS"), (u) => u.startsWith("moss-app://app/"), "MOSS's window");
    const showsBot = (id: string) => `!!document.querySelector('[data-bot-row="${id}"][aria-current=true]')`;
    await moss.waitFor("MOSS's bots", `!!document.querySelector('[data-bot-row="${bramble}"]')`, 60_000);
    await part(async () => {
      await moss.waitFor(`MOSS at ${bramble} after the click that started it`, showsBot(bramble), 30_000);
      await moss.waitFor("the question, to be answered there", "document.body.innerText.includes('Which colour?') || null", 30_000);
      return "it opened at that bot, with the question there";
    });
    // 2. MOSS runs, at another bot.
    // (A card of the engine's own, that this app's key was lost, may lie over the window: put aside first, as a person does.)
    const away = async (): Promise<void> => { await x.until("MOSS's window with no card over it", 10_000, async () => await moss.eval<boolean>("(() => { const over = document.querySelector('[data-dialog-cards=window]'); over?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); return over === null; })()") || undefined, 300); await moss.click('[data-bot-row="alpha"]'); await moss.waitFor("MOSS at alpha", showsBot("alpha"), 20_000); };
    await part(async () => {
      await away();
      await click(x.host.screen, x.host.log, "acc-bot-2", main);
      await moss.waitFor(`MOSS from alpha to ${bramble}`, showsBot(bramble), 30_000);
      return "with MOSS at another bot, the click went to this one";
    });

    await part(async () => {
      await c.request("session.interrupt", { id: main });
      await away();
      await c.request("session.send", { id: main, message: { text: "ACCEPTANCE-CALL ask_card {}", clientMessageId: crypto.randomUUID() } }, 30_000);
      const card = await x.until("the bot's card", 90_000, async () => (await c.request<{ cards: { id: string; bot?: string }[] }>("card.list")).cards.find((k) => k.bot === bramble)?.id, 300);
      await x.until("the host hearing of the bot's card", 30_000, () => (x.host.log().includes(`router: ${card} placed`) ? true : undefined), 200);
      await tap(/a tap of four fingers: the window of the card that waits comes to the front \(MOSS\)/, "the tap going to the bot's card");
      await moss.waitFor(`MOSS from alpha to ${bramble}, by the tap`, showsBot(bramble), 30_000);
      await x.approve(card);
      return "with MOSS at another bot, a four-finger tap went to the one whose card waited";
    });

    // 3. A coding session, MOSS Code not running; it opens at the newest by itself, so the click is for the older.
    const [older, newer] = x.sessions;
    await part(async () => { await click(x.host.screen, x.host.log, "acc-code-1", older); await started("code"); return "the click on a coding session's started MOSS Code"; });
    const codePort = x.freePort();
    const codeApp = x.startCodeApp(codePort);
    const code = await open(codeApp, codePort, "MOSS Code");
    const codeLog = () => x.readLog(codeApp.log);
    const codeAt = async (): Promise<string | undefined> => {
      for (const d of await code.documents()) {
        const id = await code.evaluate(d.session, "document.querySelector('.cl-sidebar [data-session][aria-current=page]')?.getAttribute('data-session') ?? null").catch(() => null);
        if (typeof id === "string") return id;
      }
      return undefined;
    };
    const codeShows = (id: string, what: string) => x.until(what, 60_000, async () => ((await codeAt()) === id ? true : undefined), 400, () => why(x.host.log()));
    await x.until("MOSS Code at a session", 90_000, async () => ((await codeAt()) !== undefined ? true : undefined), 400);
    await part(async () => { await codeShows(older, "MOSS Code at the notification's session after the click that started it"); return "it opened at that session"; });
    const toNewer = async (): Promise<void> => {
      await x.until("MOSS Code at the other session", 60_000, async () => {
        if ((await codeAt()) === newer) return true;
        for (const d of await code.documents()) {
          const row = await code.sessionRowCenter(d.session, newer).catch(() => undefined);
          if (row !== undefined) { await code.click(d.session, row.x, row.y); break; }
        }
        return undefined;
      }, 1_500);
    };
    await part(async () => {
      await toNewer();
      await click(x.host.screen, x.host.log, "acc-code-2", older);
      await codeShows(older, "MOSS Code from the other session to the notification's");
      return "with MOSS Code at another session, the click went to this one";
    });

    // A session that isn't shown asks something: the engine says so itself, the host alone shows it.
    await part(async () => {
      await toNewer();
      await ask(older, "code");
      const id = `code:${older}`;
      await click(x.host.screen, x.host.log, id);
      await codeShows(older, "MOSS Code from the other session to the one that asks");
      await x.until("its question, to be answered there", 30_000, async () => {
        for (const d of await code.documents()) if ((await code.evaluate(d.session, "document.body.innerText.includes('Which colour?')").catch(() => false)) === true) return true;
        return undefined;
      }, 400);
      if (shows(x.host.log(), id) !== 1 || shows(codeLog(), id) !== 0) x.fail(`the question of ${older} was shown ${shows(x.host.log(), id)} time(s) by the host and ${shows(codeLog(), id)} by MOSS Code`);
      await c.request("session.interrupt", { id: older });
      return "a coding session that asked while another one was shown was told of by the host, and the click went to its question";
    });

    // 4. A bot's, shown by MOSS Code: MOSS's to open.
    await part(async () => {
      const was = await codeAt();
      let nowAt: string | undefined;
      await away();
      await click(x.codeScreen, codeLog, "acc-bot-3", main);
      await x.until(`MOSS from alpha to ${bramble}, by MOSS Code's notification`, 30_000, async () => { nowAt = await codeAt(); return (await moss.eval<boolean>(showsBot(bramble)).catch(() => false)) ? true : undefined; }, 400, () => `MOSS Code went from ${String(was)} to ${String(nowAt)}; ${why(codeLog())}`);
      if ((await codeAt()) !== was) x.fail(`MOSS Code left its session for a bot's notification (it shows ${String(await codeAt())})`);
      return "one about a bot, pressed in MOSS Code, went to MOSS and left MOSS Code where it was";
    });

    // 5. What it was about is deleted before the press.
    await part(async () => {
      seam(x.host.screen, `notify ${JSON.stringify({ id: "acc-gone", title: "Acceptance", session: older })}`);
      await x.until("the notification of the session that goes", 20_000, () => (shows(x.host.log(), "acc-gone") > 0 ? true : undefined), 200);
      await toNewer();
      const removed = await c.request<{ card?: string }>("session.delete", { id: older, confirm: true });
      if (removed.card !== undefined) await x.approve(removed.card);
      await x.until("the session deleted", 60_000, async () => ((await c.request("session.get", { id: older }).then(() => true, () => false)) ? undefined : true), 400);
      await click(x.host.screen, x.host.log, "acc-gone");
      await x.until("the answer to that press", 30_000, () => (/notify: [^\n]*is gone/.test(x.host.log()) ? true : undefined), 200, () => why(x.host.log()));
      await new Promise((r) => setTimeout(r, 3_000));
      if ((await codeAt()) !== newer) x.fail(`the notification of a deleted session moved MOSS Code off ${newer} (it shows ${String(await codeAt())})`);
      return "one whose session was deleted left MOSS Code where it was";
    });

    // 6. Both programs run: a bot's real one is shown by the host alone.
    await part(async () => {
      const first = (await talks()).find((b) => b.id === "alpha")!.mainSession;
      await ask(first, "alpha");
      const again = await x.until("the notification of alpha's question", 90_000, () => /notify: [^\n]*\(([^)\n]*question:alpha[^)\n]*)\)/.exec(x.host.log())?.[1], 300);
      await new Promise((r) => setTimeout(r, 3_000));
      if (shows(x.host.log(), again) !== 1 || shows(codeLog(), again) !== 0) x.fail(`alpha's question was shown ${shows(x.host.log(), again)} time(s) by the host and ${shows(codeLog(), again)} by MOSS Code`);
      return "with both running, a bot's question was shown by the host alone";
    });
    if (failed.length > 0) x.fail(`${failed.length} of the clicks: ${failed.map((f, i) => `(${i + 1}) ${f}`).join(" ")} [right: ${done.join("; ") || "none"}]`);
    return done.join("; ");
  } finally {
    for (const b of await talks().catch(() => [])) await c.request("session.interrupt", { id: b.mainSession }).catch(() => undefined);
    for (const cdp of cdps) cdp.close();
    for (const app of apps) if (x.alive(app.proc)) await x.endChild(app.proc);
  }
}
