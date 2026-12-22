// MOSS's look in MOSS Editor is a default and the person's own settings win (lane CE14). The host half keeps the look in the editor
// server's machine settings, which win over the person's User/settings.json, so it leaves out every look key the person set there
// (plugins/vscode/shared/look.ts `machineSettings`). This row is the person's side of it: they turn the minimap on and pick another
// colour theme in their own settings file, the app and its engine are quit and started again, and both are theirs; a look key they
// didn't set (the editor's font) keeps MOSS's value; their values in their file are as they set them. The file is put back as it was at the end.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseSettings } from "../../plugins/vscode/shared/look";
import { fail, openOwnPanel, sleep, until, type ExampleCtx } from "./example-steps";
import { answerTrust, EDITOR_FILE, EDITOR_LOOK_STEP, inTreeHas, openFile, osName, out, PLUGIN_ID, pressInTree, TITLE, VIEW, workbench, workbenchFacts } from "./editor-step";
import { ensureCodingSession, FILES_FOLDER, toCodingSession } from "./ui-steps";

export { EDITOR_LOOK_STEP };
export const SKIPPED_NO_RESTART = "editor: this run does not own its app (no restartApp: only a unit's own window can quit and start it again), so the look row proves nothing here";

/** The person's own choices: a theme MOSS never picks and the minimap MOSS's look turns off. */
// By its id now: a setting with the old name ("Default Dark+") is rewritten by the editor itself in the person's file.
export const PERSON_THEME = "Dark+";
export const PERSON_KEYS = { "editor.minimap.enabled": true, "workbench.colorTheme": PERSON_THEME } as const;
/** The side bar of the person's theme as the page reads it (Default Dark+'s `sideBar.background`, #252526). */
const DARK_PLUS_SIDEBAR = "rgb(37, 37, 38)";

/** The person's settings file as they would write it: what was there, their two keys, a comment and a trailing comma. */
export function personFile(before: string | undefined): string {
  const had = before === undefined ? {} : (parseSettings(before) ?? {});
  const body = JSON.stringify({ ...had, ...PERSON_KEYS }, null, 2);
  return `// the person's own settings\n${body.replace(/\n}$/, ",\n}")}\n`;
}

/** `#rrggbb` (or `#rrggbbaa`) as the page's `rgb(r, g, b)`. */
export function rgbOf(hex: string): string | undefined {
  const m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(hex.trim());
  if (m === null) return undefined;
  const n = parseInt(m[1]!, 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

const FACTS_JS = `JSON.stringify((() => {
  const shown = (e) => { const r = e.getBoundingClientRect(); const st = getComputedStyle(e); return r.width > 0 && r.height > 0 && st.display !== 'none' && st.visibility !== 'hidden'; };
  const wb = document.querySelector('.monaco-workbench');
  const side = document.querySelector('.part.sidebar');
  const lines = document.querySelector('.editor-instance .monaco-editor .view-lines');
  return {
    minimap: [...document.querySelectorAll('.monaco-workbench .editor-instance .minimap')].some(shown),
    editors: document.querySelectorAll('.editor-instance .monaco-editor').length,
    themeClass: [wb ? wb.className : '', document.body.className, document.documentElement.className].join(' ').replace(/\\s+/g, ' '),
    sidebar: side ? getComputedStyle(side).backgroundColor : '',
    font: lines ? getComputedStyle(lines).fontFamily.slice(0, 120) : '',
  };
})())`;
interface Facts { minimap: boolean; editors: number; themeClass: string; sidebar: string; font: string }

export async function editorLookStep(ctx: ExampleCtx): Promise<string> {
  if (ctx.restartApp === undefined) { console.error(SKIPPED_NO_RESTART); return SKIPPED_NO_RESTART; }
  const data = join(ctx.home, "plugin-data", PLUGIN_ID, "server", "data");
  const userFile = join(data, "User", "settings.json");
  const machineFile = join(data, "Machine", "settings.json");
  const before = existsSync(userFile) ? readFileSync(userFile, "utf8") : undefined;
  const mine = personFile(before);
  try {
    mkdirSync(dirname(userFile), { recursive: true });
    writeFileSync(userFile, mine);
    out(`look_person_set keys=${JSON.stringify(PERSON_KEYS)} machine_before=${existsSync(machineFile) ? readFileSync(machineFile, "utf8").replace(/\s+/g, "").slice(0, 160) : "none"}`);

    await ctx.restartApp();
    out("look_app_restarted=true");
    const code = (await ensureCodingSession(ctx, { withFile: true })) ?? fail("this run has no coding session after the restart");
    mkdirSync(join(dirname(ctx.home), FILES_FOLDER), { recursive: true });
    if (!existsSync(join(dirname(ctx.home), FILES_FOLDER, EDITOR_FILE))) writeFileSync(join(dirname(ctx.home), FILES_FOLDER, EDITOR_FILE), "first line\n");
    await toCodingSession(ctx.cdp, code, (what, selector, text, ms) => pressInTree(ctx, what, selector, text, ms));
    if (!(await inTreeHas(ctx, VIEW))) await openOwnPanel(ctx.cdp, TITLE, 60_000);
    const session = await until("the editor's workbench drawn in the panel after the restart", 90_000, () => workbench(ctx), () => workbenchFacts(ctx));
    await answerTrust(ctx, session);
    out(`look_file_opened_by=${await openFile(ctx, session)}`);

    const machine = parseSettings(readFileSync(machineFile, "utf8")) ?? {};
    const scoped = Object.entries((machine["workbench.colorCustomizations"] ?? {}) as Record<string, Record<string, string>>);
    const mossSidebar = scoped.length === 1 ? rgbOf(scoped[0]![1]["sideBar.background"] ?? "") : undefined;
    const read = async (): Promise<Facts | undefined> => {
      const v = await ctx.cdp.evaluate(session, FACTS_JS).catch(() => undefined);
      return typeof v === "string" ? (JSON.parse(v) as Facts) : undefined;
    };
    // The editor and its minimap draw a moment after the file opens.
    const f = (await until("the file's editor drawn with the person's minimap", 30_000, async () => { const x = await read(); return x !== undefined && x.editors > 0 && x.minimap ? x : undefined; }).catch(() => undefined)) ?? (await read());
    if (f === undefined) fail("the workbench's facts could not be read after the restart");
    // Their theme by its class on the workbench, else by its own side bar colour (Default Dark+'s #252526; the Modern themes' are others).
    const byClass = /dark_plus/.test(f!.themeClass);
    const theirTheme = byClass || f!.sidebar === DARK_PLUS_SIDEBAR;
    const notMossColours = mossSidebar === undefined || f!.sidebar !== mossSidebar;
    const mossFont = /ui-monospace/.test(f!.font);
    // The editor may write the file itself (its own settings migrations); what counts is that the person's two values are as they set them.
    const now = readFileSync(userFile, "utf8");
    const kept = parseSettings(now) ?? {};
    const fileKept = Object.entries(PERSON_KEYS).every(([k, v]) => kept[k] === v);
    out(`look_after minimap_shown=${f!.minimap} their_theme=${theirTheme} (by_class=${byClass}) theme_class=${JSON.stringify((f!.themeClass.match(/\S*(dark|light|plus|modern|theme)\S*/g) ?? []).join(' ').slice(0, 300))} sidebar=${f!.sidebar} moss_sidebar=${mossSidebar ?? "none"} moss_font=${mossFont} font=${JSON.stringify(f!.font)} their_values_kept=${fileKept} their_file_unchanged=${now === mine} their_file=${JSON.stringify(now.slice(0, 300))} machine_keys=${JSON.stringify(Object.keys(machine))} machine_scopes=${JSON.stringify(scoped.map(([k]) => k))}`);
    const problems: string[] = [];
    if (!f!.minimap) problems.push("the minimap the person turned on isn't shown");
    if (Object.hasOwn(machine, "editor.minimap.enabled") || Object.hasOwn(machine, "workbench.colorTheme")) problems.push("the machine settings still hold a key the person set");
    if (!theirTheme) problems.push(`the workbench isn't drawn in the person's theme ${PERSON_THEME} (its classes: ${f!.themeClass.slice(0, 120)})`);
    if (!notMossColours) problems.push(`the person's theme is drawn in MOSS's colours (side bar ${f!.sidebar})`);
    if (!mossFont) problems.push(`the editor's font, a key the person didn't set, isn't MOSS's (${f!.font})`);
    if (!fileKept) problems.push(`the person's own values in their settings file changed: ${JSON.stringify(now.slice(0, 200))}`);
    if (problems.length > 0) fail(problems.join("; "));
    return `editor ${osName()}: after the restart the person's own settings won: the minimap they turned on is shown, the workbench is in their theme (${PERSON_THEME}) with no MOSS colour, the editor's font they didn't set is MOSS's, and the values in their settings file are as they set them`;
  } finally {
    // Their file as it was before this row, so the rows after it see the unit's own state.
    if (before === undefined) rmSync(userFile, { force: true });
    else writeFileSync(userFile, before);
    await sleep(500);
  }
}
