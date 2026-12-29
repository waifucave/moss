// The editor's lists and dialogs use text markers in ordinary DOM controls. Keep the existing
// buttons, handlers and titles. Only the known controls get a MOSS drawing. The panel's bar and
// strip ask for theirs (`panelHost`).
import { iconElement, type MossIconName } from "@waifucave/moss-plugin-sdk/ui";
import { appearanceOf, hexColor, isBlue } from "../../../vendor/craft/host-theme";
import { editorLanguage } from "../../../vendor/craft/language";

type Tokens = Readonly<Record<string, string | number>>;

const controls = new Map<string, MossIconName>([
  ["key-here", "keyframe"], ["timeline-menu", "more"], ["param-menu", "more"], ["tip-close", "close"],
]);

// The row and tab glyphs identify the kind of artwork. No model or filename is inspected.
const rowKinds = new Map<string, MossIconName>([
  ["▤", "layers"], ["◆", "mesh"], ["▦", "warp"], ["↻", "rotate"],
  ["▶", "play"], ["▣", "folder"], ["▧", "image"], ["☺", "smile"], ["·", "dot"],
]);
const filters = new Map<string, MossIconName>([
  ["part", "layers"], ["artMesh", "mesh"], ["warp", "warp"], ["rotation", "rotate"],
]);
const slots = [
  "button.kind-filter", ".view-controls button", "button.menu-button", "button.float-close", ".tab-close",
  "button.close", "button.row-toggle", ".row .icon", ".tab-icon", ".ctx-menu .check", ".param .onkey",
  "button[data-testid=play]", "button[data-testid=key-here]",
  "button[title^='Previous frame']", "button[title^='Next frame']",
].join(",");

function drawing(el: HTMLElement, text: string): MossIconName | undefined {
  const id = el.dataset.testid ?? "";
  if (el.matches(".kind-filter")) return filters.get(el.dataset.filterKind ?? "");
  if (id === "play") return text.endsWith("Stop") ? "stop" : "play";
  if (el.matches(".row-toggle.hide")) return text === "◌" ? "eye-off" : "eye";
  if (el.matches(".row-toggle.lock")) return text === "■" ? "lock" : "unlock";
  if (el.matches(".row .icon")) return rowKinds.get(text);
  if (el.matches(".tab-icon")) return text === "▶" ? "play" : "mesh";
  if (el.matches(".param .onkey")) return text === "◆" ? "keyframe" : "shape-diamond";
  if (el.matches(".check")) return text ? "check" : undefined;
  if (el.matches(".float-close, .tab-close, button.close") || text === "×") return "close";
  if (el.title === "Zoom in") return "zoom-in";
  if (el.title === "Zoom out") return "zoom-out";
  if (el.title.startsWith("Flip left and right")) return "flip-x";
  if (el.title.startsWith("Previous frame")) return "step-back";
  if (el.title.startsWith("Next frame")) return "step";
  if (el.matches(".menu-button")) return "more";
  return controls.get(id);
}

function paint(el: HTMLElement) {
  if (el.childElementCount) return;
  const text = el.textContent?.trim() ?? "";
  const name = drawing(el, text);
  if (!name) return;
  const button = el.matches("button");
  const caption = button ? text.replace(/^[^a-z0-9]+/i, "") : "";
  const icon = iconElement(name, button ? 14 : 12, el.ownerDocument);
  if (button && !el.hasAttribute("aria-label") && !caption && el.title) el.setAttribute("aria-label", el.title);
  if (caption) {
    const label = el.ownerDocument.createElement("span");
    label.className = "moss-caption";
    label.textContent = caption;
    el.replaceChildren(icon, label);
  } else {
    el.replaceChildren(icon);
  }
}

// The panel layout's own colours (Mochi Maker's packages/editor/src/panel.css), by the same rule as the other Quiet editors
// (vendor/craft/quiet/moss_quiet.rs, `Palette::of`): the quieter surface is behind, and the cards are lighter than it in both.
export const quiet = (dark: boolean) => ({
  ground: dark ? "color.surface" : "color.canvas", card: dark ? "color.raised" : "color.surface", field: "color.control",
  hover: "state.hover.background", on: "state.selected.background", line: "color.hairline.raised", text: "color.text",
  dim: "color.text.muted", faint: "color.text.placeholder", main: "color.accent.fill", "main-ink": "color.accent.contrast",
  warn: "color.attention", error: "color.danger", ok: "color.success",
});

/** What the editor's panel layout asks of its host: its presence (the editor lays itself out for a panel) and MOSS's drawings. */
export const panelHost = (frame: unknown) => ({
  /** MOSS's language, taken as the editor starts. */
  language: editorLanguage(),
  icon: (name: string, size: number): Element | null => {
    const drawing = iconElement(name as MossIconName, size, (frame as HTMLIFrameElement).contentDocument ?? document);
    // A name MOSS has no drawing for: the editor keeps its own sign.
    return drawing.firstElementChild?.getAttribute("d") === "undefined" ? null : drawing;
  },
});

export function editorLook(doc: Document, tokens: Tokens) {
  const root = doc.documentElement;
  const appearance = appearanceOf(tokens);
  root.dataset.mossAppearance = appearance;
  root.dataset.appearance = appearance;
  root.style.colorScheme = appearance;
  for (const [name, key] of Object.entries(quiet(appearance === "dark"))) {
    const value = hexColor(tokens[key]), variable = `--q-${name}`;
    if (value && !isBlue(value)) root.style.setProperty(variable, value);
    else root.style.removeProperty(variable);
  }
}

export function mountControls(doc: Document) {
  const mark = (el: Element) => {
    if (el.matches(slots)) paint(el as HTMLElement);
    el.querySelectorAll<HTMLElement>(slots).forEach(paint);
  };
  mark(doc.body);
  // Switching workspaces or toggling playback replaces some buttons or just their text.
  // Process only the new nodes. Never watch the canvas drawing loop or poll the page.
  const observer = new MutationObserver(changes => {
    for (const change of changes) {
      for (const node of change.addedNodes) {
        if (node.nodeType === 1) {
          const el = node as Element;
          if (!el.matches("[data-moss-icon], .moss-caption") && (el.childElementCount || el.matches(slots))) mark(el);
        } else if (node.nodeType === 3 && node.parentElement?.matches(slots)) {
          paint(node.parentElement);
        }
      }
    }
  });
  observer.observe(doc.body, { childList: true, subtree: true });
  return () => observer.disconnect();
}
