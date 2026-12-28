// A simulator's screen as text: baguette's accessibility tree (`describe_ui`) made into one line an element, and the search for one element by its name.
// Places are points as the person sees the screen, turned with it: the tree's own frames are in the panel's unturned points, and so are touches.

export interface Point { x: number; y: number }
export interface Rect extends Point { width: number; height: number }
export type Turn = "portrait" | "portrait-upside-down" | "landscape-left" | "landscape-right";
/** The panel's size in unturned points, and how the picture on it is turned. */
export interface Glass { width: number; height: number; turn: Turn }

export interface Element {
  kind: string;
  name: string;
  id?: string;
  value?: string;
  states: string[];
  /** What is on the screen of it. */
  place: Rect;
  /** Where a finger lands on it. */
  at: Point;
  disabled: boolean;
  /** The elements inside it are the ones after it, up to this index. */
  end: number;
}
export interface Reading { glass: Glass; app: string; elements: Element[] }

const TURNS: readonly string[] = ["portrait", "portrait-upside-down", "landscape-left", "landscape-right"];
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const words = (v: unknown): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const sideways = (t: Turn) => t === "landscape-left" || t === "landscape-right";

/** The screen's size as it is seen. */
export const seenSize = (g: Glass) => (sideways(g.turn) ? { width: g.height, height: g.width } : { width: g.width, height: g.height });

/** A seen point as the panel's own. */
export function toPanel(p: Point, g: Glass): Point {
  switch (g.turn) {
    case "portrait": return p;
    case "portrait-upside-down": return { x: g.width - p.x, y: g.height - p.y };
    case "landscape-left": return { x: p.y, y: g.height - p.x };
    case "landscape-right": return { x: g.width - p.y, y: p.x };
  }
}

/** A rectangle of the panel as it is seen. */
export function toSeen(r: Rect, g: Glass): Rect {
  switch (g.turn) {
    case "portrait": return r;
    case "portrait-upside-down": return { x: g.width - r.x - r.width, y: g.height - r.y - r.height, width: r.width, height: r.height };
    case "landscape-left": return { x: g.height - r.y - r.height, y: r.x, width: r.height, height: r.width };
    case "landscape-right": return { x: r.y, y: g.width - r.x - r.width, width: r.height, height: r.width };
  }
}

const KINDS: Readonly<Record<string, string>> = {
  StaticText: "text", TextField: "field", TextArea: "field", SearchField: "field", SecureTextField: "password field", CheckBox: "switch", Switch: "switch",
  GenericElement: "element", PopUpButton: "button", MenuButton: "button", RadioButton: "button", Tab: "tab", ProgressIndicator: "progress", BusyIndicator: "progress",
};
/** The kinds a person can use: listed even without a name. */
const USABLE = new Set(["button", "field", "password field", "switch", "slider", "link", "tab", "stepper", "picker"]);

function kindOf(role: string, subrole: string): string {
  for (const r of [subrole, role]) {
    const own = KINDS[r.replace(/^AX/, "")];
    if (own !== undefined) return own;
  }
  return role.replace(/^AX/, "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase() || "element";
}

function rect(v: unknown): Rect | undefined {
  if (!isObject(v)) return undefined;
  const { x, y, width, height } = v;
  return [x, y, width, height].every((n) => typeof n === "number" && Number.isFinite(n)) ? { x, y, width, height } as Rect : undefined;
}

/** The part of `r` that is on the screen; none when no whole point of it is. */
function onScreen(r: Rect, size: { width: number; height: number }): Rect | undefined {
  const x = Math.max(0, r.x), y = Math.max(0, r.y);
  const width = Math.min(size.width, r.x + r.width) - x, height = Math.min(size.height, r.y + r.height) - y;
  return width >= 1 && height >= 1 ? { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) } : undefined;
}

/** baguette's tree as the elements a person sees, in its order. What is hidden or off the screen is left out, and so is what has nothing to say. */
export function readTree(tree: unknown): Reading | undefined {
  if (!isObject(tree) || !isObject(tree.screen)) return undefined;
  const { width, height, orientation } = tree.screen;
  if (typeof width !== "number" || typeof height !== "number" || !(width > 0) || !(height > 0)) return undefined;
  const glass: Glass = { width, height, turn: TURNS.includes(String(orientation)) ? orientation as Turn : "portrait" };
  const size = seenSize(glass);
  const elements: Element[] = [];
  /** Of the system's own: the small signs of the status bar, and what lies across the bottom without a name (a keyboard does). */
  const signs = new Set<Element>();
  const bottoms: Rect[] = [];
  const walk = (node: unknown, parent: Element | undefined, root: boolean): void => {
    if (!isObject(node) || node.hidden === true) return;
    let own = parent;
    const frame = rect(node.frame);
    const place = frame === undefined ? undefined : onScreen(toSeen(frame, glass), size);
    let added: Element | undefined;
    if (!root && place !== undefined) {
      const kind = kindOf(words(node.role), words(node.subrole));
      const name = words(node.label) || words(node.title);
      const id = words(node.identifier);
      const said = words(node.value);
      const value = kind === "switch" ? (said === "1" ? "on" : said === "0" ? "off" : said) : said === name && kind !== "field" ? "" : said;
      const usable = USABLE.has(kind);
      const repeats = parent !== undefined && !usable && value === "" && name === parent.name;
      if ((name !== "" || value !== "" || usable) && !repeats) {
        const finger = isObject(node.activationPoint) ? rect({ ...node.activationPoint, width: 0, height: 0 }) : undefined;
        const spot = finger === undefined ? undefined : toSeen(finger, glass);
        const inside = spot !== undefined && spot.x >= place.x && spot.x < place.x + place.width && spot.y >= place.y && spot.y < place.y + place.height;
        const disabled = node.enabled === false;
        added = {
          kind, name, ...(id !== "" && id !== name ? { id } : {}), ...(value !== "" ? { value } : {}), place, disabled, end: 0,
          at: inside ? { x: Math.round(spot!.x), y: Math.round(spot!.y) } : { x: Math.floor(place.x + place.width / 2), y: Math.floor(place.y + place.height / 2) },
          states: [...(disabled ? ["disabled"] : []), ...(node.focused === true ? ["focused"] : [])],
        };
        elements.push(added);
        own = added;
        if (kind === "element" && place.y < 64 && place.height <= 20) signs.add(added);
      } else if (name === "" && place.width >= size.width * 0.95 && place.y + place.height >= size.height - 2 && place.y > size.height * 0.2) bottoms.push(place);
    }
    if (Array.isArray(node.children)) for (const c of node.children) walk(c, own, false);
    if (added !== undefined) added.end = elements.length;
  };
  walk(tree, undefined, true);
  const seen = withoutKeyboard(withoutStatusBar(elements, signs, glass.width), bottoms, size);
  return { glass, app: words(tree.label) || words(tree.title), elements: seen };
}

/** The elements that are kept, each still knowing what is inside it. */
function only(elements: readonly Element[], keep: (e: Element) => boolean): Element[] {
  let n = 0;
  const before = [0, ...elements.map((e) => (n += keep(e) ? 1 : 0))];
  return elements.flatMap((e) => (keep(e) ? [{ ...e, end: before[e.end]! }] : []));
}

/** The clock, the signal and the battery stand in every reading and are not the app's; nor is the island of an iPhone, which the tree puts in the upright
 *  screen's middle even when the screen is turned. */
function withoutStatusBar(all: Element[], signs: ReadonlySet<Element>, width: number): Element[] {
  const elements = only(all, (e) => !(e.kind === "element" && e.place.y <= 24 && e.place.height >= 25 && e.place.height <= 45 && Math.abs(e.place.x + e.place.width / 2 - width / 2) <= 2));
  if (signs.size < 2) return elements;
  const top = Math.min(...[...signs].map((e) => e.place.y)) - 6, bottom = Math.max(...[...signs].map((e) => e.place.y + e.place.height)) + 6;
  return only(elements, (e) => !(["element", "text"].includes(e.kind) && e.place.y >= top && e.place.y + e.place.height <= bottom));
}

/** During keyboard presentation AX can send the keys before their container. Only infer a docked
 *  keyboard from a full-width letter row and the staggered row directly under it. */
function keyboardRows(elements: Element[], size: { width: number; height: number }): Rect | undefined {
  const keys = elements.filter(e => e.kind === "button" && /^\p{L}$/u.test(e.name) && e.place.y >= size.height / 2);
  for (const first of keys) {
    const { x, y, width, height } = first.place;
    if (x > width / 2 || width < size.width / 14 || width > size.width / 9 || height < 20) continue;
    const row = keys.filter(e => e.place.y === y && e.place.height === height).sort((a, b) => a.place.x - b.place.x);
    if (row.length < 9 || row[0] !== first || row.at(-1)!.place.x + width < size.width * 0.95) continue;
    if (!row.every((e, i) => Math.abs(e.place.x - x - i * width) <= 3)) continue;
    const lower = keys.filter(e => Math.abs(e.place.y - y - height) <= 2 && e.place.height === height);
    if ([0.5, 1.5].every(n => lower.some(e => Math.abs(e.place.x - x - n * width) <= 2))) {
      return { x: 0, y, width: size.width, height: size.height - y };
    }
  }
  return undefined;
}

/** The keyboard as one element in place of its forty keys, and without what it covers. */
function withoutKeyboard(elements: Element[], bottoms: readonly Rect[], size: { width: number; height: number }): Element[] {
  if (!elements.some((e) => e.states.includes("focused"))) return elements;
  const within = (e: Element, r: Rect) => e.at.y >= r.y && e.at.x >= r.x && e.at.x < r.x + r.width;
  const place = bottoms.find((r) => elements.filter((e) => e.kind === "button" && e.name.length === 1 && within(e, r)).length >= 9) ?? keyboardRows(elements, size);
  if (place === undefined) return elements;
  const left = only(elements, (e) => !within(e, place));
  return [...left, { kind: "keyboard", name: "", states: [], place, at: { x: Math.floor(place.x + place.width / 2), y: Math.floor(place.y + place.height / 2) }, disabled: false, end: left.length + 1 }];
}

const NAME_MAX = 160;
/** How many elements one answer lists. */
export const LINES_MAX = 200;

/** Words from the app: always in quotes, so that they can't begin a line of their own. */
function quoted(s: string, whole: boolean): string {
  return whole || s.length <= NAME_MAX ? JSON.stringify(s) : `${JSON.stringify(s.slice(0, NAME_MAX))} [cut: ${NAME_MAX} of ${s.length} characters; read it by name or at its place]`;
}

/** An element in a few words: its kind and what it is called. */
export const called = (e: Element): string => `${e.kind}${e.name !== "" ? ` ${quoted(e.name, false)}` : e.id !== undefined ? ` id ${JSON.stringify(e.id)}` : ""}`;

export function line(e: Element, whole = false): string {
  const name = e.name !== "" ? ` ${quoted(e.name, whole)}` : "";
  const id = e.id !== undefined && e.name === "" ? ` id ${JSON.stringify(e.id)}` : "";
  return `${e.kind}${name}${id}${e.value !== undefined ? ` = ${quoted(e.value, whole)}` : ""} ${e.place.x},${e.place.y} ${e.place.width}x${e.place.height}${e.states.map((s) => ` ${s}`).join("")}`;
}

/** The lines of a list of elements, from the one numbered `from` on. */
export function lines(list: readonly Element[], from = 0, whole = false): string {
  const shown = list.slice(from, from + LINES_MAX);
  const left = list.length - from - shown.length;
  return shown.map((e) => line(e, whole)).join("\n") + (left > 0 ? `\n[cut: ${shown.length} of ${list.length} elements; read again with from: ${from + shown.length}]` : "");
}

/** Two readings that say the same are the same screen. */
export const sameKey = (r: Reading): string => `${r.glass.turn}|${r.app}|${r.elements.map((e) => line(e, true)).join("\n")}`;

/** What stands at a point: the smallest element there. */
export function at(r: Reading, p: Point): Element | undefined {
  let best: Element | undefined;
  for (const e of r.elements) {
    if (p.x < e.place.x || p.y < e.place.y || p.x >= e.place.x + e.place.width || p.y >= e.place.y + e.place.height) continue;
    if (best === undefined || e.place.width * e.place.height <= best.place.width * best.place.height) best = e;
  }
  return best;
}

const plain = (s: string) => words(s).normalize("NFC").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');

/** Accessibility flattens whitespace, and iOS may compose letters or curl quotes. An insertion can be anywhere
 *  in the field. A replacement must account for its entire value. */
export function fieldShows(value: string, text: string, replace: boolean): boolean {
  const want = plain(text), seen = plain(value);
  return replace || !want ? seen === want : seen.includes(want);
}

/** The elements of this name (or this identifier), whole: as written, else without regard to capitals. One without a name goes by what stands in it,
 *  as an empty field does by its hint. */
export function named(r: Reading, name: string, kind?: string): Element[] {
  const of = r.elements.filter((e) => kind === undefined || e.kind === kind.toLowerCase().trim());
  const want = plain(name);
  const says = (e: Element) => plain(e.name || (e.value ?? ""));
  const exact = of.filter((e) => says(e) === want || e.id === name);
  return exact.length > 0 ? exact : of.filter((e) => says(e).toLowerCase() === want.toLowerCase());
}

const SHOWN = 8;
/** Why a name doesn't lead to one element, with what there is instead. */
export function notOne(r: Reading, name: string, kind: string | undefined, found: readonly Element[]): string {
  const what = kind === undefined ? "element" : kind;
  if (found.length > 1) {
    const kinds = new Set(found.map((e) => e.kind)).size;
    return `${found.length} elements are named ${JSON.stringify(name)}: ${found.slice(0, SHOWN).map((e) => `${e.kind} at ${e.at.x},${e.at.y}`).join(", ")}${found.length > SHOWN ? ` and ${found.length - SHOWN} more` : ""}. Give x and y${kinds > 1 ? ", or kind" : ""}.`;
  }
  const near = r.elements.filter((e) => e.name !== "" && (plain(e.name).toLowerCase().includes(plain(name).toLowerCase()) || plain(name).toLowerCase().includes(plain(e.name).toLowerCase())));
  const others = near.length > 0 ? near : r.elements.filter((e) => USABLE.has(e.kind) && e.name !== "");
  return `No ${what} on the screen is named ${JSON.stringify(name)}.${others.length > 0 ? ` There is: ${others.slice(0, SHOWN).map(called).join(", ")}${others.length > SHOWN ? ` and ${others.length - SHOWN} more` : ""}.` : ""} It may be further down: swipe, then read.`;
}
