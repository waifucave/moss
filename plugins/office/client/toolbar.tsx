// Sheets' command bar (vendor/craft/README.md): GridCraft's own title row, ribbon and File tab are off, and this one row,
// drawn with MOSS's tokens and toolbar controls like the rest of the panel, sits above the sheet (its formula bar, sheet
// tabs and status row stay, in MOSS's theme). The file's name comes first, then the commands a person uses most; what the
// width there is can't hold goes into More, with About and the rest of GridCraft's commands from its own command list.
// Each command runs one of GridCraft's commands by id through the editor's page API (`execute`), the same channel a bot's
// OfficeExecute uses. Bold, italic, underline, wrap and the alignments show the active cell's state, as the editor tells
// it (`format`, on each change). Menus are MOSS's own (the core draws them). The sheet keeps the keyboard: a press never
// takes the focus from it.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { PluginApi } from "@waifucave/moss-plugin-sdk";
import { useMenu } from "@waifucave/moss-plugin-sdk/ui";
import type { CellFormat, EditorLike } from "./editor";

/** The command-bar setting (the manifest's `sheetsLook`): MOSS's toolbar (the default), or GridCraft's own ribbon, both in MOSS's look. */
export const LOOK_SETTING = "sheetsLook";
export type Look = "themed" | "toolbar";

/** The look in force: the setting's value, MOSS's toolbar when unset or unreadable. */
export function lookOf(api: Pick<PluginApi, "settings">): Promise<Look> {
  return Promise.resolve()
    .then(() => api.settings.get<string>(LOOK_SETTING))
    .then((v) => (v === "themed" ? "themed" : "toolbar"), () => "toolbar" as const);
}

/** A line icon on the 24 px grid in the text colour, drawn at the bar's size and stroke (styles.css, docs/brand.md rule 6). */
function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

/** One choice of a toolbar menu: the command it runs (the button's own when absent) and its parameters. */
export interface ToolbarChoice { label: string; id?: string; params?: Record<string, unknown> }

/** A command of the bar: one of GridCraft's commands by id, or (`choices`) a MOSS menu of commands with their parameters.
 *  `group` draws a hairline where it changes; `pressed` reads the active cell's format. */
export interface ToolbarCommand {
  id: string;
  label: string;
  group: number;
  icon?: string;
  text?: string;
  /** The active cell's own value, drawn in place of `text` (its font's name, its size), when the editor has said it. */
  value?: (f: CellFormat) => string | undefined;
  choices?: readonly ToolbarChoice[];
  pressed?: (f: CellFormat) => boolean;
}

/** A size as the cell has it: 11, 10.5. */
export const sizeText = (size: number | undefined): string | undefined => (typeof size === "number" && Number.isFinite(size) && size > 0 ? String(Math.round(size * 10) / 10) : undefined);

const FONTS = ["Aptos", "Calibri", "Arial", "Helvetica", "Times New Roman", "Georgia", "Verdana", "Courier New"];
const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72];
/** The standard colours, by name (the person's own colours stay in their document). */
const COLOURS: readonly [string, string][] = [
  ["Black", "#000000"], ["White", "#FFFFFF"], ["Dark red", "#C00000"], ["Red", "#FF0000"], ["Orange", "#FFC000"], ["Yellow", "#FFFF00"],
  ["Light green", "#92D050"], ["Green", "#00B050"], ["Light blue", "#00B0F0"], ["Blue", "#0070C0"], ["Dark blue", "#002060"], ["Purple", "#7030A0"],
];
const BORDERS: readonly [string, string][] = [
  ["Bottom border", "bottom"], ["Top border", "top"], ["Left border", "left"], ["Right border", "right"], ["All borders", "all"],
  ["Outside borders", "outside"], ["Thick outside borders", "thickOutside"], ["No border", "none"],
];

/** GridCraft's commands on the bar, most used first: what doesn't fit goes into More from the end. */
export const TOOLBAR: readonly ToolbarCommand[] = [
  { group: 1, id: "edit.undo", label: "Undo", icon: "M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11" },
  { group: 1, id: "edit.redo", label: "Redo", icon: "m15 14 5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13" },
  { group: 2, id: "home.bold", label: "Bold", icon: "M6 12h9a4 4 0 0 1 0 8H6V4h8a4 4 0 0 1 0 8", pressed: (f) => f.bold === true },
  { group: 2, id: "home.italic", label: "Italic", icon: "M19 4h-9M14 20H5M15 4 9 20", pressed: (f) => f.italic === true },
  { group: 2, id: "home.underline", label: "Underline", icon: "M6 4v6a6 6 0 0 0 12 0V4M4 20h16", pressed: (f) => f.underline === true },
  { group: 3, id: "home.fontName", label: "Font", text: "Font", value: (f) => (typeof f.font === "string" && f.font !== "" ? f.font : undefined), choices: FONTS.map((name) => ({ label: name, params: { name } })) },
  { group: 3, id: "home.fontSize", label: "Font size", text: "Size", value: (f) => sizeText(f.size), choices: SIZES.map((size) => ({ label: String(size), params: { size } })) },
  { group: 3, id: "home.fontColor", label: "Text colour", icon: "M6 16 12 4l6 12M8.5 11h7M4 20h16", choices: [{ label: "Automatic", params: { color: "auto" } }, ...COLOURS.map(([label, color]) => ({ label, params: { color } }))] },
  { group: 3, id: "home.fillColor", label: "Fill colour", icon: "m5 12 7-7 6 6-7 7zM12 5 9 2M4 21h16", choices: [{ label: "No fill", params: { color: "none" } }, ...COLOURS.map(([label, color]) => ({ label, params: { color } }))] },
  { group: 4, id: "home.alignLeft", label: "Align left", icon: "M15 12H3M17 18H3M21 6H3", pressed: (f) => f.align === "left" },
  { group: 4, id: "home.alignCenter", label: "Center", icon: "M17 12H7M19 18H5M21 6H3", pressed: (f) => f.align === "center" },
  { group: 4, id: "home.alignRight", label: "Align right", icon: "M21 12H9M21 18H7M21 6H3", pressed: (f) => f.align === "right" },
  { group: 4, id: "home.wrapText", label: "Wrap text", icon: "M4 6h16M4 12h13a3 3 0 0 1 0 6h-5M14 16l-2 2 2 2M4 18h4", pressed: (f) => f.wrap === true },
  {
    group: 4,
    id: "home.mergeCenter",
    label: "Merge",
    icon: "M4 5v14M20 5v14M8 12h8M10 10l-2 2 2 2M14 10l2 2-2 2",
    choices: [{ label: "Merge & Center", id: "home.mergeCenter" }, { label: "Merge Across", id: "home.mergeAcross" }, { label: "Merge Cells", id: "home.mergeCells" }, { label: "Unmerge Cells", id: "home.unmergeCells" }],
  },
  { group: 5, id: "home.borders", label: "Borders", icon: "M4 4h16v16H4zM4 12h16M12 4v16", choices: BORDERS.map(([label, preset]) => ({ label, params: { preset } })) },
  { group: 6, id: "home.percent", label: "Percent style", text: "%" },
  { group: 6, id: "home.comma", label: "Comma style", text: "0,0" },
  { group: 6, id: "home.decreaseDecimal", label: "Decrease decimal", text: ".0" },
  { group: 6, id: "home.increaseDecimal", label: "Increase decimal", text: ".00" },
  { group: 7, id: "home.insertRows", label: "Insert row", icon: "M3 12h18M3 6h18M12 15v6M9 18h6" },
  { group: 7, id: "home.insertColumns", label: "Insert column", icon: "M12 3v18M6 3v18M15 12h6M18 9v6" },
  { group: 7, id: "home.deleteRows", label: "Delete row", icon: "M3 12h18M3 6h18M9 18h6" },
  { group: 7, id: "home.deleteColumns", label: "Delete column", icon: "M12 3v18M6 3v18M15 12h6" },
];

/** Every id the toolbar's own commands and menus run (More's GridCraft part leaves them out). */
export function toolbarIds(commands: readonly ToolbarCommand[] = TOOLBAR): Set<string> {
  return new Set(commands.flatMap((c) => [c.id, ...(c.choices ?? []).map((x) => x.id ?? c.id)]));
}

/** A command of GridCraft's list (`commands`): its id, its name, where its ribbon puts it, its parameters. */
export interface EditorCommand { id: string; label?: string; menu?: string[]; params?: string; enabled?: boolean }

/** The panel's own file actions do these: More leaves them out. */
const FILE_ACTIONS = new Set(["file.new", "file.open", "file.save", "file.saveAs", "file.close"]);

/** Whether a command runs with no parameters (its params say none is required: `{range?, on?}` yes, `{name: …}` no). */
export function runsBare(params: string | undefined): boolean {
  const body = (params ?? "").trim().replace(/^\{/, "").replace(/\}$/, "");
  let depth = 0;
  let part = "";
  const parts: string[] = [];
  for (const ch of body) {
    if ("{[(".includes(ch)) depth++;
    else if ("}])".includes(ch)) depth--;
    if (ch === "," && depth === 0) {
      parts.push(part);
      part = "";
    } else part += ch;
  }
  parts.push(part);
  return parts.every((x) => {
    const key = (x.split(":")[0] ?? "").trim();
    return key === "" || key.endsWith("?") || key === "…" || key === "...";
  });
}

type MenuItem = Parameters<ReturnType<typeof useMenu>>[0][number];
type ShowMenu = (items: readonly MenuItem[], at: { x: number; y: number }) => Promise<string | null>;

/** GridCraft's commands that its ribbon shows and that run with no parameters, less the toolbar's own and the panel's file
 *  actions, under their ribbon tab and group (its own names). Item ids are the command ids. */
export function moreMenu(list: readonly EditorCommand[], shown: Set<string> = toolbarIds()): MenuItem[] {
  const tabs = new Map<string, Map<string, MenuItem[]>>();
  for (const c of list) {
    if (typeof c.id !== "string" || shown.has(c.id) || FILE_ACTIONS.has(c.id) || !runsBare(c.params)) continue;
    const [tab, group = ""] = c.menu ?? [];
    if (tab === undefined || tab === "") continue;
    const groups = tabs.get(tab) ?? new Map<string, MenuItem[]>();
    tabs.set(tab, groups);
    const items = groups.get(group) ?? [];
    groups.set(group, items);
    items.push({ id: c.id, label: c.label ?? c.id, ...(c.enabled === false ? { enabled: false } : {}) });
  }
  return [...tabs].map(([tab, groups]) => ({
    label: tab,
    submenu: [...groups].flatMap(([group, items], i) => (group === "" || groups.size === 1 ? [...(i > 0 ? [{ type: "separator" as const }] : []), ...items] : [{ label: group, submenu: items }])),
  }));
}

/** One control of the bar, ours or GridCraft's: a key, its label, how it draws, and what a press does. */
interface BarItem { key: string; label: string; group: number; icon?: string; text?: string; /** Text that is the cell's own value (a font's name), faded when long. */ value?: boolean; pressed?: boolean; disabled?: boolean; choices?: readonly { label: string; run: () => void }[]; run?: () => void; attrs?: Record<string, string> }

/** One of the file's own actions (the panel's), drawn with the bar's controls. */
export interface FileAction { key: string; label: string; run: () => void; disabled?: boolean; attrs?: Record<string, string> }

/** More's three dots, filled at the weight of the bar's other icons (a stroked dot of the bar's width read as disabled). */
function MoreIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true">
      <circle cx="5" cy="12" r="1.9" />
      <circle cx="12" cy="12" r="1.9" />
      <circle cx="19" cy="12" r="1.9" />
    </svg>
  );
}
const CARET = "m7 10 5 5 5-5";

/** A control's text; a value (a font's name) longer than its room fades out at its end, as the shell does (no "…"). */
function ToolText({ text, fades }: { text: string; fades: boolean }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null || !fades) return;
    const check = () => el.toggleAttribute("data-fade", el.scrollWidth > el.clientWidth + 1);
    check();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, fades]);
  return <span className="office__tooltext" ref={ref}>{text}</span>;
}

/** How many of `widths` (in order, gaps included) fit in `room`. */
export function fitting(widths: readonly number[], room: number): number {
  let used = 0;
  for (let i = 0; i < widths.length; i++) {
    used += widths[i]!;
    if (used > room) return i;
  }
  return widths.length;
}

/** The least the file's name keeps before commands go into More, and More's own button with its gap. */
const NAME_MIN = 96;
const NAME_GAP = 6;
const MORE_WIDTH = 34;
/** A control's gap, and the hairline's room where a group starts. */
const GAP = 2;
const GROUP_GAP = 9;

/** MOSS's command bar over the sheet: the file's name (with its unsaved dot), then Save and the commands, one row; what the
 *  width can't hold, About and GridCraft's other commands are in More. A refusal is said under it. */
export function SheetsToolbar(props: ToolbarProps & { /** Tests: the menu shown (default MOSS's, `useMenu`). */ menu?: ShowMenu }) {
  const shown = useMenu();
  return <Toolbar {...props} menu={props.menu ?? shown} />;
}

interface ToolbarProps {
  editor: Pick<EditorLike, "call">;
  /** The active cell's format (what Bold and the rest show). */
  format?: CellFormat;
  /** The file's name and unsaved dot, first in the row. */
  name: ReactNode;
  /** The file's main action, right after the name. */
  save?: FileAction;
  /** The file's other actions, after the commands (the first into More). */
  file?: readonly FileAction[];
  about?: () => void;
  disabled?: boolean;
  commands?: readonly ToolbarCommand[];
}

function Toolbar({ editor, format = {}, name, save, file = [], about, disabled = false, commands = TOOLBAR, menu }: ToolbarProps & { menu: ShowMenu }) {
  const [error, setError] = useState<string | undefined>(undefined);
  const exec = (label: string, id: string, params: Record<string, unknown> = {}) => {
    setError(undefined);
    editor.call("execute", [id, params]).catch((e: unknown) => setError(`${label}: ${e instanceof Error ? e.message : String(e)}`));
  };
  const fileItem = (f: FileAction, group: number): BarItem => ({ key: f.key, label: f.label, group, text: f.label, run: f.run, ...(f.disabled === true ? { disabled: true } : {}), ...(f.attrs !== undefined ? { attrs: f.attrs } : {}) });
  const items: BarItem[] = [
    ...(save !== undefined ? [fileItem(save, 0)] : []),
    ...commands.map((c): BarItem => ({
      key: c.id,
      label: c.label,
      group: c.group,
      ...(c.icon !== undefined ? { icon: c.icon } : {}),
      ...(c.value?.(format) !== undefined ? { text: c.value(format), value: true } : c.text !== undefined ? { text: c.text } : {}),
      ...(c.pressed !== undefined ? { pressed: c.pressed(format) } : {}),
      ...(c.choices !== undefined
        ? { choices: c.choices.map((x) => ({ label: x.label, run: () => exec(`${c.label} (${x.label})`, x.id ?? c.id, x.params ?? {}) })) }
        : { run: () => exec(c.label, c.id) }),
      attrs: { "data-command": c.id },
    })),
    ...file.map((f) => fileItem(f, 99)),
  ];

  // What fits: each control's width, measured once while it shows, against the row's width now (a ResizeObserver).
  const row = useRef<HTMLDivElement | null>(null);
  const widths = useRef(new Map<string, number>());
  const [count, setCount] = useState(items.length);
  // A control whose text changes (the cell's font or size) is measured again.
  const keys = items.map((x) => `${x.key}:${x.group}:${x.text ?? ""}`).join(",");
  useLayoutEffect(() => {
    const el = row.current;
    if (el === null) return;
    const measure = () => {
      for (const b of el.querySelectorAll<HTMLElement>("[data-bar-key]")) if (b.offsetWidth > 0) widths.current.set(`${b.dataset.barKey!}:${b.textContent ?? ""}`, b.offsetWidth);
      // A row not laid out (no width yet, as in a test's document) keeps every control.
      if (el.clientWidth === 0) return setCount(items.length);
      const cs = getComputedStyle(el);
      const inner = el.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
      const need = items.map((x, i) => (widths.current.get(`${x.key}:${x.text ?? ""}`) ?? 32) + GAP + (i > 0 && items[i - 1]!.group !== x.group ? GROUP_GAP : 0));
      const next = fitting(need, inner - NAME_MIN - NAME_GAP - MORE_WIDTH);
      setCount((n) => (n === next ? n : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [keys]);

  // After each layout: should the row still have wrapped (a width measured before a font loaded), one more control goes.
  useLayoutEffect(() => {
    const el = row.current;
    const more = el?.querySelector<HTMLElement>("[data-office-more]");
    const first = el?.firstElementChild as HTMLElement | null | undefined;
    if (el === null || el === undefined || more == null || first == null || el.clientWidth === 0) return;
    const mid = (x: HTMLElement) => x.offsetTop + x.offsetHeight / 2;
    if (Math.abs(mid(more) - mid(first)) > 4 && count > 0) setCount(count - 1);
  });

  const visible = items.slice(0, count);
  const hidden = items.slice(count);
  const below = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.bottom };
  };
  const press = (x: BarItem, el: HTMLElement) => {
    if (x.choices === undefined) return x.run?.();
    const choices = x.choices;
    void menu(choices.map((c, i) => ({ id: String(i), label: c.label })), below(el)).then((picked) => {
      if (picked !== null) choices[Number(picked)]?.run();
    });
  };
  const more = (el: HTMLElement) => {
    const at = below(el);
    setError(undefined);
    // The bar's own controls that didn't fit, then About, then GridCraft's other commands from its own list.
    const runs = new Map<string, () => void>();
    const own: MenuItem[] = hidden.map((x): MenuItem => {
      if (x.choices !== undefined) {
        return {
          label: x.label,
          submenu: x.choices.map((c, i) => {
            runs.set(`bar:${x.key}:${i}`, c.run);
            return { id: `bar:${x.key}:${i}`, label: c.label };
          }),
        };
      }
      runs.set(`bar:${x.key}`, () => x.run?.());
      return { id: `bar:${x.key}`, label: x.label, ...(x.disabled === true || disabled ? { enabled: false } : {}), ...(x.pressed !== undefined ? { type: "checkbox" as const, checked: x.pressed } : {}) };
    });
    if (about !== undefined) runs.set("bar:about", about);
    const head: MenuItem[] = [...own, ...(own.length > 0 && about !== undefined ? [{ type: "separator" as const }] : []), ...(about !== undefined ? [{ id: "bar:about", label: "About Sheets" }] : [])];
    void editor
      .call("commands", [])
      .then(
        (r) => (Array.isArray(r) ? r : Array.isArray((r as { commands?: unknown } | null)?.commands) ? (r as { commands: unknown[] }).commands : []) as EditorCommand[],
        () => [] as EditorCommand[],
      )
      .then(async (list) => {
        const rest = disabled ? [] : moreMenu(list, toolbarIds(commands));
        const names = new Map(list.map((c) => [c.id, c.label ?? c.id]));
        const picked = await menu([...head, ...(rest.length > 0 && head.length > 0 ? [{ type: "separator" as const }] : []), ...rest], at);
        if (picked === null) return;
        const ours = runs.get(picked);
        if (ours !== undefined) return ours();
        exec(names.get(picked) ?? picked, picked);
      });
  };

  return (
    <div className="office__toolbar" role="toolbar" aria-label="Sheet" data-office-toolbar="" ref={row}>
      <div className="office__toolbar-name">{name}</div>
      {visible.map((x, i) => (
        <button
          type="button"
          key={x.key}
          className={`office__tool${x.icon === undefined && (x.text ?? "").length > 3 ? " office__tool--text" : ""}${x.value === true ? " office__tool--value" : ""}`}
          title={x.label}
          aria-label={x.label}
          data-bar-key={x.key}
          {...(i > 0 && visible[i - 1]!.group !== x.group ? { "data-group-start": "" } : {})}
          {...(x.pressed !== undefined ? { "aria-pressed": x.pressed } : {})}
          {...(x.choices !== undefined ? { "aria-haspopup": "menu" as const, "data-menu": "" } : {})}
          {...(x.attrs ?? {})}
          disabled={disabled || x.disabled === true}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => press(x, e.currentTarget)}
        >
          {x.icon !== undefined ? <Icon d={x.icon} /> : <ToolText text={x.text ?? ""} fades={x.value === true} />}
          {x.choices !== undefined ? (
            <svg className="office__caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={CARET} />
            </svg>
          ) : null}
        </button>
      ))}
      <button type="button" className="office__tool office__tool--more" title="More" aria-label="More" aria-haspopup="menu" data-office-more="" data-hidden={hidden.map((x) => x.key).join(" ")} onMouseDown={(e) => e.preventDefault()} onClick={(e) => more(e.currentTarget)}>
        <MoreIcon />
      </button>
      {error !== undefined ? <p className="office__note office__note--error" role="alert">{error}</p> : null}
    </div>
  );
}
