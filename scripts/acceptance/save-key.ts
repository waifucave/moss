// The person's own save key in a Craft editor, proven the way a person would find out: something is changed, the key is pressed as a
// real key over the editor, the panel is closed, the file is opened again, and the change is in it. Then the same with Shift, which
// asks for a place and leaves the first file as it was.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { fail, layerDocs, sleep, until, type ExampleCtx } from "./example-steps";

/** The trusted key presses of a save over the editor drawn in `canvas`: the platform's own command key (Meta on macOS, Control elsewhere) held with S. */
export async function pressSaveKey(ctx: ExampleCtx, plugin: string, canvas: string, shift = false): Promise<string> {
  const at = await until(`the editor's canvas (${canvas})`, 20_000, async () => {
    for (const d of await layerDocs(ctx.cdp, plugin)) {
      const c = await ctx.cdp.centerOf(d.session, canvas).catch(() => undefined);
      if (c !== undefined) return { session: d.session, c };
    }
    return undefined;
  });
  await ctx.cdp.click(at.session, at.c.x, at.c.y);
  await sleep(500);
  const mod = process.platform === "darwin" ? { key: "Meta", code: "MetaLeft", vk: 91, bit: 4 } : { key: "Control", code: "ControlLeft", vk: 17, bit: 2 };
  const bits = mod.bit | (shift ? 8 : 0);
  const send = (params: Record<string, unknown>) => ctx.cdp.send("Input.dispatchKeyEvent", params, at.session);
  const s = { key: shift ? "S" : "s", code: "KeyS", windowsVirtualKeyCode: 83, modifiers: bits };
  await send({ type: "rawKeyDown", key: mod.key, code: mod.code, windowsVirtualKeyCode: mod.vk, modifiers: mod.bit });
  if (shift) await send({ type: "rawKeyDown", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16, modifiers: bits });
  await send({ type: "keyDown", ...s });
  await send({ type: "keyUp", ...s });
  if (shift) await send({ type: "keyUp", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16, modifiers: mod.bit });
  await send({ type: "keyUp", key: mod.key, code: mod.code, windowsVirtualKeyCode: mod.vk, modifiers: 0 });
  return `${mod.key}+${shift ? "Shift+" : ""}S`;
}

export interface KeySaved {
  label: string;
  plugin: string;
  canvas: string;
  /** The file on disk, and where Save as puts the other one (and, for an editor that asks first, a third). */
  file: string;
  as: string;
  third?: string;
  /** Starts the panel's editor and opens the file of this name from the rows' folder. */
  open(name: string): Promise<void>;
  /** One real change; it returns once the panel shows the unsaved dot. */
  edit(mark: string): Promise<void>;
  dirty(): Promise<boolean>;
  /** Closes the panel; a question about unsaved changes is a failure. */
  close(): Promise<void>;
  /** What the open document holds, in the editor's own words or by the file it was opened from; it changes with every edit. */
  holds(file: string): Promise<string>;
  /** What the panel says of its last save. */
  note(): Promise<string>;
  /** The question an editor asks before it saves for the first time or as another file: answered here. */
  asked?(): Promise<void>;
  /** Starts the panel with a new document, made from no file; where that one is saved; and what it holds after the first save and
   *  after the second, so that a save that emptied the open document fails here. `between`: what a person does before the second change. */
  fresh?: { start(): Promise<void>; to: string; one: string; both: string; between?(): Promise<void> };
  /** An editor whose own Save can be told from its Save as: chosen inside it (its command search has one), it is the panel's Save. */
  inside?: string;
  /** An editor that never writes over the file it opened: its first Save asks for a place too. */
  asksFirst?: boolean;
  out(line: string): void;
  /** The unit's answers file of the save picker. */
  picks: string;
}

/** What a panel says when the picker was refused (vendor/craft/save-key.ts, `pickRefused`). */
const TOO_LATE = "Not saved yet: use Save as";
const sha = (file: string): string => new Bun.CryptoHasher("sha256").update(readFileSync(file)).digest("hex").slice(0, 16);

export async function savedByKey(ctx: ExampleCtx, k: KeySaved): Promise<string> {
  const press = async (shift: boolean, to: string, picked: boolean): Promise<string> => {
    const was = existsSync(to) ? sha(to) : "none";
    if (picked) writeFileSync(k.picks, `save=${to}\n`);
    try {
      const key = await pressSaveKey(ctx, k.plugin, k.canvas, shift);
      if (picked) await k.asked?.();
      let again = false;
      await until(`${basename(to)} written after ${key}`, 60_000, async () => {
        if (existsSync(to) && sha(to) !== was) return true;
        // MOSS opens its picker only just after a press, and a busy runner can take longer to ask: the panel then says what to do, and a person does it.
        if (picked && !again && (await k.note()).startsWith(TOO_LATE)) {
          again = true;
          k.out(`save_key ${k.label} ${key} came too late for the picker; the panel said so, and Save as was pressed`);
          await pressSaveKey(ctx, k.plugin, k.canvas, true);
          await k.asked?.();
        }
        return undefined;
      }, async () => `the panel's note: ${(await k.note()) || "none"}`);
      await until(`the unsaved dot gone after ${key}`, 45_000, async () => ((await k.dirty()) ? undefined : true));
      // The panel says it, and only then is it done: until then the tab may still be taking the file's name.
      await until(`the panel saying that it saved after ${key}`, 30_000, async () => ((await k.note()).startsWith("Saved") ? true : undefined), async () => `the panel's note: ${(await k.note()) || "none"}`);
      k.out(`save_key ${k.label} ${key} ${basename(to)} ${was} -> ${sha(to)} note=${await k.note()}`);
      return key;
    } finally {
      if (picked) writeFileSync(k.picks, "");
    }
  };
  /** Saved stays saved: the panel asks the editor again and again, and none of its answers may bring the unsaved dot back. */
  const stays = async (): Promise<void> => {
    for (let i = 0; i < 8; i++) {
      await sleep(1000);
      if (await k.dirty()) fail(`${k.label}: a document that was just saved reads as unsaved again (${i + 1} s later)`);
    }
  };
  /** Closed and opened again, the document holds what it held when it was saved. */
  const again = async (file: string, want: string): Promise<void> => {
    await k.close();
    await k.open(basename(file));
    const got = await k.holds(file);
    k.out(`save_key ${k.label} opened_again ${basename(file)} holds=${got.slice(0, 120)}`);
    if (got !== want) fail(`${k.label}: ${basename(file)} opened again holds ${got.slice(0, 160)}, not ${want.slice(0, 160)}`);
    if (await k.dirty()) fail(`${k.label}: ${basename(file)} reads as unsaved just after it was opened`);
  };
  for (const file of [k.as, k.third]) if (file !== undefined) rmSync(file, { force: true });
  const original = sha(k.file);
  await k.open(basename(k.file));
  const first = await k.holds(k.file);
  await k.edit("KEY-ONE");
  if (sha(k.file) !== original) fail(`${k.label}: ${basename(k.file)} changed on disk before anything was saved`);
  const home = k.asksFirst === true ? k.as : k.file;
  const key = await press(false, home, k.asksFirst === true);
  const one = await k.holds(home);
  if (one === first) fail(`${k.label}: the change isn't in ${basename(home)} (it holds ${one.slice(0, 160)})`);
  if (k.asksFirst === true) {
    // It knows its place now: the next one asks nothing.
    await k.edit("KEY-HOME");
    await press(false, home, false);
    if (sha(k.file) !== original) fail(`${k.label}: the file that was opened changed on disk`);
  }
  const saved = await k.holds(home);
  await again(home, saved);
  const kept = sha(home);
  await k.edit("KEY-TWO");
  const other = k.asksFirst === true ? k.third! : k.as;
  const shifted = await press(true, other, true);
  const two = await k.holds(other);
  if (two === saved) fail(`${k.label}: the change isn't in ${basename(other)}`);
  if (sha(home) !== kept) fail(`${k.label}: ${shifted} changed ${basename(home)}, which it was to leave as it was`);
  await again(other, two);
  if (k.inside !== undefined) {
    await k.edit("KEY-IN");
    const was = sha(other);
    const at = await until(`${k.label}'s editor`, 20_000, async () => {
      for (const d of await layerDocs(ctx.cdp, k.plugin)) if ((await ctx.cdp.evaluate(d.session, `!!document.querySelector(${JSON.stringify(k.canvas)})`).catch(() => false)) === true) return d.session;
      return undefined;
    });
    await ctx.cdp.evaluate(at, `(void ${k.inside}, true)`);
    await until(`${basename(other)} written after the editor's own Save`, 60_000, async () => (sha(other) !== was ? true : undefined), async () => `the panel's note: ${(await k.note()) || "none"}`);
    await until("the unsaved dot gone after the editor's own Save", 45_000, async () => ((await k.dirty()) ? undefined : true));
    k.out(`save_key ${k.label} inside ${basename(other)} ${was} -> ${sha(other)} note=${await k.note()}`);
  }
  await k.close();
  if (k.fresh !== undefined) {
    const to = k.fresh.to;
    rmSync(to, { force: true });
    await k.fresh.start();
    await k.edit("KEY-ONE");
    const held = async (want: string): Promise<void> => {
      const got = await k.holds(to);
      if (got !== want) fail(`${k.label}: the new document ${basename(to)} holds ${got.slice(0, 160)}, not ${want}`);
    };
    await press(false, to, true);
    await stays();
    await held(k.fresh.one);
    await k.fresh.between?.();
    await k.edit("KEY-TWO");
    await press(false, to, false);
    await stays();
    await held(k.fresh.both);
    await again(to, k.fresh.both);
    await k.close();
  }
  return `${k.label}: ${key} wrote ${basename(home)}${k.asksFirst === true ? " (asked for its place once)" : ""} and ${shifted} wrote ${basename(other)}, each closed and opened again with the change in it${k.inside === undefined ? "" : "; its own Save, chosen inside it, wrote the file too"}${k.fresh === undefined ? "" : "; a new document asked for its place once, then was written there, and stayed saved"}`;
}
