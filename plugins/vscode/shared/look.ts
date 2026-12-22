// How MOSS Editor looks like MOSS: the live layer tokens (the same ones MOSS's own panels are drawn with, light or dark) turned
// into the editor's colour customizations and a few product settings. Pure. The host half writes the result as the server's
// MACHINE settings (`<data>/server/data/Machine/settings.json`), which the workbench reads live; nothing of it needs a new build
// of the editor. Machine settings are the server's remote user settings and win over the person's own User/settings.json, so the
// host half leaves out every look key the person set there (`machineSettings`): MOSS's look is a default, the person's value wins.
// Neutral colours only (no blue), MOSS's own focus ring and fonts.
/** The layer's tokens by name (`useTokens()`): strings and numbers. */
export type Tokens = Readonly<Record<string, string | number>>;

/** What the host half writes: the scheme the tokens are for and the settings object. */
export interface Look { scheme: "dark" | "light"; settings: Record<string, unknown> }

const HEX = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const hex = (tokens: Tokens, name: string): string | undefined => {
  const v = tokens[name];
  return typeof v === "string" && HEX.test(v.trim()) ? v.trim() : undefined;
};

/** Dark or light: the `appearance` the app tells every part (never "system"), else how bright the canvas is (none: light). */
export function schemeOf(tokens: Tokens): "dark" | "light" {
  if (tokens.appearance === "dark" || tokens.appearance === "light") return tokens.appearance;
  const c = hex(tokens, "color.canvas")?.slice(1);
  if (c === undefined) return "light";
  const full = c.length <= 4 ? [...c.slice(0, 3)].map((ch) => ch + ch).join("") : c.slice(0, 6);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  return 0.299 * r! + 0.587 * g! + 0.114 * b! < 128 ? "dark" : "light";
}

/** The editor's colour keys and the MOSS token each is drawn from. */
export const COLOR_KEYS: Readonly<Record<string, string>> = {
  "editor.background": "color.surface",
  "editor.foreground": "color.text",
  "editorCursor.foreground": "color.text",
  "editor.lineHighlightBackground": "state.hover.background",
  "editor.selectionBackground": "state.selected.background",
  "editorLineNumber.foreground": "color.text.muted",
  "editorLineNumber.activeForeground": "color.text",
  "editorIndentGuide.background1": "color.hairline",
  "editorWidget.background": "color.float",
  "editorWidget.border": "color.hairline.raised",
  "editorGroupHeader.tabsBackground": "color.canvas",
  "editorGroup.border": "color.hairline",
  "tab.activeBackground": "color.surface",
  "tab.inactiveBackground": "color.canvas",
  "tab.activeForeground": "color.text",
  "tab.inactiveForeground": "color.text.muted",
  "tab.border": "color.hairline",
  "tab.activeBorderTop": "color.accent.fill",
  "sideBar.background": "color.canvas",
  "sideBar.foreground": "color.text.secondary",
  "sideBar.border": "color.hairline",
  "sideBarSectionHeader.background": "color.canvas",
  "sideBarTitle.foreground": "color.text.muted",
  "activityBar.background": "color.canvas",
  "activityBar.foreground": "color.text",
  "activityBar.inactiveForeground": "color.text.muted",
  "activityBar.border": "color.hairline",
  "activityBar.activeBorder": "color.accent.fill",
  // The built-in Modern themes draw these in blue (the selected bar icon's lavender, the Restricted Mode badge's slate, hover and
  // focus marks): every one is MOSS's neutral instead.
  "activityBar.activeBackground": "state.selected.background",
  "activityBar.activeFocusBorder": "focus.ring.color",
  "activityBarTop.foreground": "color.text",
  "activityBarTop.inactiveForeground": "color.text.muted",
  "activityBarTop.activeBorder": "color.accent.fill",
  "statusBarItem.prominentBackground": "state.selected.background",
  "statusBarItem.prominentForeground": "color.text",
  "statusBarItem.prominentHoverBackground": "state.pressed.background",
  "statusBarItem.hoverBackground": "state.hover.background",
  "statusBarItem.remoteBackground": "color.canvas",
  "statusBarItem.remoteForeground": "color.text.muted",
  "statusBarItem.focusBorder": "focus.ring.color",
  "statusBar.focusBorder": "focus.ring.color",
  "toolbar.hoverBackground": "state.hover.background",
  "toolbar.activeBackground": "state.pressed.background",
  "inputOption.activeBackground": "state.selected.background",
  "inputOption.activeBorder": "focus.ring.color",
  "inputOption.activeForeground": "color.text",
  "list.highlightForeground": "color.text",
  "list.focusHighlightForeground": "color.text",
  "pickerGroup.foreground": "color.text.muted",
  "editorLink.activeForeground": "color.text",
  "notificationLink.foreground": "color.text",
  "settings.modifiedItemIndicator": "color.accent.fill",
  "checkbox.background": "color.control",
  "checkbox.border": "color.hairline.raised",
  "button.hoverBackground": "color.accent.fill",
  "sash.hoverBorder": "focus.ring.color",
  "editorSuggestWidget.selectedBackground": "state.selected.background",
  "editorSuggestWidget.highlightForeground": "color.text",
  "editorSuggestWidget.focusHighlightForeground": "color.text",
  "terminal.tab.activeBorder": "color.accent.fill",
  // Icons, info marks and links the built-in themes draw in blue: the Restricted Mode banner's shield, the info icons and squiggles,
  // the symbol icons of the outline and suggestions, the extension view's buttons and badges.
  "banner.iconForeground": "color.text.secondary",
  "notificationsInfoIcon.foreground": "color.text.muted",
  "problemsInfoIcon.foreground": "color.text.muted",
  "editorInfo.foreground": "color.text.muted",
  "editorOverviewRuler.infoForeground": "color.text.muted",
  "minimap.infoHighlight": "color.text.muted",
  "editorMarkerNavigationInfo.background": "color.text.muted",
  "editorMarkerNavigationInfo.headerBackground": "state.hover.background",
  "editorHoverWidget.highlightForeground": "color.text",
  "peekView.border": "color.hairline.raised",
  "gitDecoration.submoduleResourceForeground": "color.text.muted",
  "symbolIcon.enumeratorMemberForeground": "color.text.secondary",
  "symbolIcon.fieldForeground": "color.text.secondary",
  "symbolIcon.interfaceForeground": "color.text.secondary",
  "symbolIcon.variableForeground": "color.text.secondary",
  "extensionButton.background": "color.accent.fill",
  "extensionButton.foreground": "color.accent.contrast",
  "extensionButton.hoverBackground": "color.accent.fill",
  "extensionButton.prominentBackground": "color.accent.fill",
  "extensionButton.prominentForeground": "color.accent.contrast",
  "extensionButton.prominentHoverBackground": "color.accent.fill",
  "extensionBadge.remoteBackground": "color.accent.fill",
  "extensionBadge.remoteForeground": "color.accent.contrast",
  "extensionIcon.verifiedForeground": "color.text.secondary",
  "extensionIcon.preReleaseForeground": "color.text.secondary",
  "extensionIcon.sponsorForeground": "color.text.secondary",
  "activityBarBadge.background": "color.accent.fill",
  "activityBarBadge.foreground": "color.accent.contrast",
  "titleBar.activeBackground": "color.canvas",
  "titleBar.activeForeground": "color.text.secondary",
  "titleBar.inactiveBackground": "color.canvas",
  "titleBar.border": "color.hairline",
  "statusBar.background": "color.canvas",
  "statusBar.foreground": "color.text.muted",
  "statusBar.border": "color.hairline",
  "statusBar.noFolderBackground": "color.canvas",
  "panel.background": "color.surface",
  "panel.border": "color.hairline",
  "panelTitle.activeForeground": "color.text",
  "panelTitle.inactiveForeground": "color.text.muted",
  "panelTitle.activeBorder": "color.accent.fill",
  "terminal.background": "color.surface",
  "terminal.foreground": "color.text",
  "list.hoverBackground": "state.hover.background",
  "list.activeSelectionBackground": "state.selected.background",
  "list.activeSelectionForeground": "state.selected.text",
  "list.inactiveSelectionBackground": "state.selected.background",
  "list.inactiveSelectionForeground": "state.selected.text",
  "focusBorder": "focus.ring.color",
  "button.background": "color.accent.fill",
  "button.foreground": "color.accent.contrast",
  "button.secondaryBackground": "state.hover.background",
  "button.secondaryForeground": "color.text",
  "input.background": "color.control",
  "input.foreground": "color.text",
  "input.border": "color.hairline.raised",
  "input.placeholderForeground": "color.text.placeholder",
  "dropdown.background": "color.float",
  "dropdown.foreground": "color.text",
  "dropdown.border": "color.hairline.raised",
  "menu.background": "color.float",
  "menu.foreground": "color.text",
  "menu.selectionBackground": "state.selected.background",
  "menu.selectionForeground": "state.selected.text",
  "menu.border": "color.hairline.raised",
  "quickInput.background": "color.float",
  "quickInput.foreground": "color.text",
  "quickInputList.focusBackground": "state.selected.background",
  "quickInputList.focusForeground": "state.selected.text",
  "textLink.foreground": "color.text",
  "textLink.activeForeground": "color.text.secondary",
  "progressBar.background": "color.accent.fill",
  "badge.background": "color.accent.fill",
  "badge.foreground": "color.accent.contrast",
  "scrollbarSlider.background": "state.hover.background",
  "scrollbarSlider.hoverBackground": "state.pressed.background",
  "scrollbarSlider.activeBackground": "state.pressed.background",
  "widget.border": "color.hairline.raised",
  "notifications.background": "color.float",
  "notifications.foreground": "color.text",
  "notifications.border": "color.hairline.raised",
  "descriptionForeground": "color.text.muted",
  "errorForeground": "color.danger",
  "gitDecoration.addedResourceForeground": "color.diff.added",
  "gitDecoration.deletedResourceForeground": "color.diff.removed",
  "diffEditor.insertedLineBackground": "color.diff.added",
  "diffEditor.removedLineBackground": "color.diff.removed",
  // Marks that carry a meaning keep it, in MOSS's colour for that meaning: errors, warnings, and git's added and deleted (gutter,
  // explorer, rulers). A meaning MOSS has no colour for (git's modified, conflicts) keeps the theme's own.
  "editorError.foreground": "color.danger",
  "problemsErrorIcon.foreground": "color.danger",
  "notificationsErrorIcon.foreground": "color.danger",
  "editorOverviewRuler.errorForeground": "color.danger",
  "minimap.errorHighlight": "color.danger",
  "list.errorForeground": "color.danger",
  "editorMarkerNavigationError.background": "color.danger",
  "editorWarning.foreground": "color.attention",
  "problemsWarningIcon.foreground": "color.attention",
  "notificationsWarningIcon.foreground": "color.attention",
  "editorOverviewRuler.warningForeground": "color.attention",
  "minimap.warningHighlight": "color.attention",
  "list.warningForeground": "color.attention.text",
  "editorMarkerNavigationWarning.background": "color.attention",
  "editorGutter.addedBackground": "color.diff.added",
  "editorGutter.deletedBackground": "color.diff.removed",
  "editorOverviewRuler.addedForeground": "color.diff.added",
  "editorOverviewRuler.deletedForeground": "color.diff.removed",
  "minimapGutter.addedBackground": "color.diff.added",
  "minimapGutter.deletedBackground": "color.diff.removed",
  "gitDecoration.untrackedResourceForeground": "color.diff.added",
  // A focused row is marked as MOSS marks one: the grey fill, and a soft line (the raised hairline) where the editor draws a focus
  // outline, so keyboard focus shows without the hard ring around every selected file. Controls keep the ring (focusBorder).
  "list.focusOutline": "color.hairline.raised",
  "list.focusAndSelectionOutline": "color.hairline.raised",
  "list.inactiveFocusOutline": "color.hairline.raised",
  "tree.inactiveIndentGuidesStroke": "color.hairline",
  "tree.indentGuidesStroke": "color.hairline.raised",
};

/** Colours for the light scheme only: the Restricted Mode banner, a dark bar with dark text in the built-in light theme, is a quiet
 *  notice on MOSS's raised surface (the dark theme's own banner already reads as one). */
export const LIGHT_ONLY_KEYS: Readonly<Record<string, string>> = {
  "banner.background": "color.raised",
  "banner.foreground": "color.text",
};

const font = (tokens: Tokens, name: string): string | undefined => {
  const v = tokens[name];
  return typeof v === "string" && v.length < 300 && !/[;{}<>]/.test(v) ? v : undefined;
};

/** Below this width (px) the panel is a narrow side panel (the drawer's default is 460): the editor folds its bars, as the
 *  neighbouring panels fold theirs (the Files header drops its computer whole, Sheets puts what doesn't fit in More): the primary
 *  side bar starts folded (its activity-bar mark unfolds it, the click behaviour already set below) and the breadcrumb row is off,
 *  so the editor itself has the room. A width of 0 (not measured yet) is wide. */
export const NARROW_PANEL_PX = 600;
export const foldedAt = (width: number): boolean => width > 0 && width < NARROW_PANEL_PX;

/** The editor's look for these tokens. A token that is missing or isn't a hex colour leaves its key out (the theme's own stays).
 *  `narrow` is the panel's own width folding its bars (above); the person's own settings still win over both forms. */
export function lookOf(tokens: Tokens, narrow = false): Look {
  const scheme = schemeOf(tokens);
  const colors: Record<string, string> = {};
  for (const [key, token] of Object.entries(COLOR_KEYS)) {
    const v = hex(tokens, token);
    if (v !== undefined) colors[key] = key.startsWith("diffEditor.") ? `${v.slice(0, 7)}22` : v;
  }
  if (scheme === "light") for (const [key, token] of Object.entries(LIGHT_ONLY_KEYS)) {
    const v = hex(tokens, token);
    if (v !== undefined) colors[key] = v;
  }
  const mono = font(tokens, "font.mono");
  const settings: Record<string, unknown> = {
    // The scheme's own built-in theme, with MOSS's colours over it; MOSS's light or dark decides it, never the browser's.
    "workbench.colorTheme": scheme === "dark" ? "Default Dark Modern" : "Default Light Modern",
    "workbench.productIconTheme": "moss-controls",
    "workbench.iconTheme": "moss-files",
    "window.autoDetectColorScheme": false,
    "workbench.colorCustomizations": colors,
    // The editor's own welcome, tips, title bar controls and menu are not MOSS's: the panel is a part of MOSS's window.
    "workbench.startupEditor": "none",
    "workbench.tips.enabled": false,
    "workbench.layoutControl.enabled": false,
    "window.commandCenter": false,
    "window.menuBarVisibility": "hidden",
    "telemetry.telemetryLevel": "off",
    "update.mode": "none",
    "editor.minimap.enabled": false,
    "workbench.activityBar.iconClickBehavior": "toggle",
    // The editor's second side bar (its chat's place) opens empty and, at the panel's 460 px, takes more room than the editor, its
    // maximise and close marks doubling the panel's own: it starts hidden, and the chat it is for is off (MOSS's sessions are the chat).
    "workbench.secondarySideBar.defaultVisibility": "hidden",
    "chat.disableAIFeatures": true,
    // A narrow panel folds its bars whole (above): the primary side bar and the breadcrumbs give way before the editor's text does.
    ...(narrow ? { "workbench.primarySideBar.defaultVisibility": "hidden", "breadcrumbs.enabled": false } : {}),
  };
  if (mono !== undefined) settings["editor.fontFamily"] = mono;
  if (mono !== undefined) settings["terminal.integrated.fontFamily"] = mono;
  return { scheme, settings };
}

/** Every key `lookOf` can write, whatever the tokens: the keys the host half owns in the machine settings. */
export const LOOK_KEYS: readonly string[] = [
  "workbench.iconTheme", "workbench.productIconTheme",
  "workbench.colorTheme", "window.autoDetectColorScheme", "workbench.colorCustomizations", "workbench.startupEditor", "workbench.tips.enabled",
  "workbench.layoutControl.enabled", "window.commandCenter", "window.menuBarVisibility", "telemetry.telemetryLevel", "update.mode",
  "editor.minimap.enabled", "workbench.activityBar.iconClickBehavior", "workbench.secondarySideBar.defaultVisibility", "chat.disableAIFeatures",
  "workbench.primarySideBar.defaultVisibility", "breadcrumbs.enabled",
  "editor.fontFamily", "terminal.integrated.fontFamily",
];

/** The file the host half writes, inside the server's data folder (`--server-data-dir`): the MACHINE settings. */
export const MACHINE_SETTINGS = ["data", "Machine", "settings.json"] as const;
/** The person's own settings, inside the same folder: read by the host half, never written. */
export const USER_SETTINGS = ["data", "User", "settings.json"] as const;

type Settings = Record<string, unknown>;
const isObject = (v: unknown): v is Settings => typeof v === "object" && v !== null && !Array.isArray(v);

/** A settings file as the editor reads it (JSON with comments and trailing commas): its object, or undefined when it isn't one.
 *  An empty file is no settings. */
export function parseSettings(text: string): Settings | undefined {
  // One pass, string-aware: comments go, and a comma goes when the next thing that is neither blank nor a comment closes an object or array.
  const skip = (from: number): number => {
    let j = from;
    for (;;) {
      while (j < text.length && /\s/.test(text[j]!)) j++;
      if (text[j] === "/" && text[j + 1] === "/") { while (j < text.length && text[j] !== "\n") j++; continue; }
      if (text[j] === "/" && text[j + 1] === "*") { const end = text.indexOf("*/", j + 2); j = end < 0 ? text.length : end + 2; continue; }
      return j;
    }
  };
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) {
      if (text[i + 1] === "*" && text.indexOf("*/", i + 2) < 0) return undefined;
      const j = skip(i);
      out += " ";
      i = j - 1;
    } else if (c === ",") {
      const j = skip(i + 1);
      if (text[j] !== "}" && text[j] !== "]") out += c;
    } else out += c;
  }
  if (out.trim() === "") return {};
  try {
    const v: unknown = JSON.parse(out);
    return isObject(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** A theme's id as the editor holds it now: its built-in themes lost their "Default " prefix, and a setting with the old name is
 *  read as the new one (upstream `migrateThemeSettingsId`). A colour scope matches the theme's id exactly, so MOSS's scope names both. */
export function themeId(name: string): string {
  const moved: Record<string, string> = { "Default Dark Modern": "Dark Modern", "Default Light Modern": "Light Modern", "Default Dark+": "Dark+", "Default Light+": "Light+" };
  return moved[name] ?? name;
}

/** What the machine settings hold: the keys already there that aren't the look's (kept as they are), then MOSS's look less every
 *  look key the person set in their own settings (`own`). MOSS's colours are scoped to MOSS's theme (`"[Dark Modern][Default Dark Modern]": {…}`),
 *  so a theme the person picked is never drawn in them, and a colour the person customized (for every theme or for that one) is
 *  theirs. */
export function machineSettings(look: Settings, own: Settings, existing: Settings = {}): Settings {
  const out: Settings = {};
  for (const [key, value] of Object.entries(existing)) if (!LOOK_KEYS.includes(key)) out[key] = value;
  for (const [key, value] of Object.entries(look)) {
    if (key === "workbench.colorCustomizations") {
      if (!isObject(value)) continue;
      const theme = look["workbench.colorTheme"];
      const names = typeof theme === "string" ? [...new Set([themeId(theme), theme])] : [];
      const theirs = isObject(own[key]) ? own[key] : {};
      const theirsScoped = names.flatMap((n) => (isObject(theirs[`[${n}]`]) ? [theirs[`[${n}]`] as Settings] : []));
      const colors: Settings = {};
      for (const [name, colour] of Object.entries(value)) {
        if (!name.startsWith("[") && !Object.hasOwn(theirs, name) && !theirsScoped.some((t) => Object.hasOwn(t, name))) colors[name] = colour;
      }
      out[key] = names.length === 0 ? colors : { [names.map((n) => `[${n}]`).join("")]: colors };
    } else if (!Object.hasOwn(own, key)) out[key] = value;
  }
  return out;
}
