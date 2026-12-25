import { MossIcon, type MossIconName } from "../../../../../packages/plugin-sdk/src/ui/icons";
import { ToolIcon } from "../../../../../packages/plugin-sdk/src/ui/icons/ToolIcon";
import { toolIcon } from "../../../../../packages/plugin-sdk/src/ui/icons/tool";
import type { Story } from "./story";
import builds from "../../../../../vendor/craft/icons.json" with { type: "json" };
import downloads from "../../../../../vendor/craft/panel-icons.json" with { type: "json" };
import shared from "../../../../../vendor/craft/common-icons.json" with { type: "json" };

// Keep the large drawings free of boxes. The second pass puts the same silhouettes side by side at the
// sizes used by the desktop controls, the mobile controls and the session picker.
const sizes = [12, 14, 15, 16, 17, 18, 20, 24, 26, 28];
const muted = "var(--moss-color-text-muted)";
const rule = "1px solid var(--moss-color-hairline)";

// The initial object study stays available for comparing visual weight as the set grows.
const objects = ["folder", "microphone", "file", "terminal", "bell", "search", "chat", "account", "branch", "shield", "controls", "globe", "sidebar", "browser", "list", "attach"] as const satisfies readonly MossIconName[];

function Sheet() {
  const columns = 8;
  return (
    <div data-icon-sheet="objects" style={{ fontFamily: "var(--moss-font-sans)", color: "var(--moss-color-text)", background: "var(--moss-color-surface)", padding: "24px 28px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", paddingBottom: 16, borderBottom: rule }}>
        <strong style={{ fontSize: 18, fontWeight: 600 }}>MOSS icons</strong>
        <span style={{ fontSize: 12, color: muted }}>48 px</span>
      </div>
      <div data-icon-masters="" style={{ display: "grid", gridTemplateColumns: `repeat(${columns}, 1fr)`, rowGap: 22, padding: "24px 0" }}>
        {objects.map(name => (
          <div key={name} style={{ display: "grid", justifyItems: "center", gap: 8 }}>
            <MossIcon name={name} size={48} />
            <span style={{ fontSize: 12, textTransform: "capitalize", color: muted }}>{name}</span>
          </div>
        ))}
      </div>
      <div style={{ borderTop: rule, paddingTop: 12 }}>
        {sizes.map(size => (
          <div key={size} style={{ display: "grid", gridTemplateColumns: `40px repeat(${objects.length}, 1fr)`, alignItems: "center", justifyItems: "center", height: 36 }}>
            <span style={{ justifySelf: "start", fontSize: 12, fontVariantNumeric: "tabular-nums", color: muted }}>{size} px</span>
            {objects.map(name => <MossIcon key={name} name={name} size={size} />)}
          </div>
        ))}
      </div>
    </div>
  );
}

// Include intermediate text-sized glyphs and the iPhone's 21 pt actions (composer, copy and share).
const sizesInUse = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 26, 28, 30, 32, 36, 40, 44, 48, 56, 64];
const cellWidths = sizesInUse.map(size => Math.max(34 + size % 2, size + 16));
const rowWidth = 160 + cellWidths.reduce((n, width) => n + width, 0) + 48;
const gridTemplateColumns = `160px ${cellWidths.map(width => width + "px").join(" ")}`;
const row = { display: "grid", gridTemplateColumns, alignItems: "center", justifyItems: "center" } as const;
const letters = { color: "var(--moss-color-text)", background: "var(--moss-color-surface)", fontFamily: "var(--moss-font-sans)", padding: 24 };
export const families: { title: string; names: MossIconName[] }[] = [
  { title: "Essentials", names: ["sidebar", "list", "browser", "attach", "search", "plus", "minus", "close", "check", "more", "gear", "controls", "filter", "filter-lines"] },
  { title: "Navigation", names: ["arrow-up", "arrow-right", "arrow-down", "arrow-left", "chevron-up", "chevron-right", "chevron-down", "chevron-left", "chevrons-left", "chevrons-vertical", "open", "expand", "collapse", "float", "focus"] },
  { title: "Workspace", names: ["window", "menu-bar", "tab", "panel", "show-panel", "split", "grid", "canvas", "home", "layers", "pin", "unpin", "pinboard", "preview"] },
  { title: "Actions", names: ["undo", "redo", "reply", "send", "copy", "clipboard", "paste", "paperclip", "share", "share-nodes", "save", "save-as", "print", "edit"] },
  { title: "Flow", names: ["sort", "shuffle", "refresh", "sync", "restore", "reset", "spinner", "history", "route", "link", "link-add", "search-off", "zoom-in", "zoom-out"] },
  { title: "Indicators", names: ["dot", "circle", "square", "check-square", "check-circle", "plus-circle", "minus-circle", "up-circle", "down-circle", "dismiss", "stop-circle", "slash-circle", "eye", "eye-off"] },
  { title: "Access", names: ["shield-plain", "shield", "shield-alert", "lock", "unlock", "key", "hand", "power", "alert", "warning", "help", "info", "question", "timeout"] },
  { title: "Conversations", names: ["chat", "chats", "agent", "account", "smile", "people", "people-add", "bell", "calendar", "clock", "bookmark", "tag", "flag", "language"] },
  { title: "Folders", names: ["folder", "folder-open", "folder-add", "folder-help", "archive", "trash", "file", "file-text", "file-image", "file-diff", "file-code", "zip", "pdf", "file-add"] },
  { title: "Code", names: ["terminal", "prompt", "code", "branch", "merge", "pull-request", "commit", "database", "chip", "bug", "flask", "speed", "wrench", "plugin"] },
  { title: "Devices", names: ["monitor", "laptop", "phone", "devices", "server", "keyboard", "hide-keyboard", "pointer", "plug", "cloud", "wifi", "wifi-off", "scan", "cloud-off"] },
  { title: "Playback", names: ["play", "pause", "stop", "skip", "film", "video", "microphone", "waveform", "volume", "mute", "music", "motion", "camera", "microphone-off"] },
  { title: "Creative", names: ["image", "photos", "palette", "brush", "pencil", "vector", "design", "character", "mochi", "shapes", "cube", "sheet", "slides", "notebook"] },
  { title: "Text", names: ["type", "text-cursor", "bold", "italic", "underline", "strikethrough", "text-color", "fill-color", "align-left", "align-center", "align-right", "justify", "wrap-text", "quote"] },
  { title: "Cells", names: ["merge-cells", "borders", "insert-row", "delete-row", "insert-column", "delete-column", "chart", "trend", "book", "download", "upload", "row", "column", "sum"] },
  { title: "Favorites", names: ["globe", "compass", "moon", "sun", "spark", "bolt", "zap-off", "brain", "rocket", "leaf", "flame", "star", "heart", "location"] },
  { title: "Tool sets", names: ["tools", "computer-use", "web-search", "checklist", "routine", "memory", "delegate", "message", "glossary", "image-create", "voice", "review", "tool-search", "workflow"] },
  { title: "Drawing", names: ["move", "scale", "fit", "frame", "section", "slice", "line", "arrow-up-right", "polygon", "text-on-path", "lasso", "cut", "crop", "select-color"] },
  { title: "Arrange", names: ["objects-left", "objects-center", "objects-right", "objects-top", "objects-middle", "objects-bottom", "distribute-x", "distribute-y", "rotate", "flip-x", "flip-y", "swap", "angle", "absolute-position"] },
  { title: "Spacing", names: ["corner-tl", "corner-tr", "corner-br", "corner-bl", "corner-radius", "corner-smoothing", "corners", "padding", "padding-x", "padding-y", "padding-top", "padding-right", "padding-bottom", "padding-left"] },
  { title: "Components", names: ["component", "instance", "component-set", "group", "ungroup", "wrap-layout", "auto-layout", "clip", "hug", "fill-container", "fixed", "gap", "slot", "section-tabs"] },
  { title: "Paths", names: ["vector-nodes", "bend", "combine", "union-shapes", "subtract", "intersect", "exclude", "shape-builder", "shape-builder-remove", "variable-width", "arc-start", "arc-sweep", "arc-ratio", "pen-nib"] },
  { title: "Colour", names: ["eyedropper", "fill", "opacity", "blend", "stroke-style", "gradient-linear", "gradient-radial", "gradient-angle", "gradient-diamond", "mask", "styles", "eraser", "marker", "highlighter"] },
  { title: "Workspace tools", names: ["menu", "assets", "library", "export-file", "import-file", "save-copy", "detach", "variable", "prototype", "grip", "board", "templates", "table", "dock-in"] },
  { title: "Links and type", names: ["connector", "curved-connector", "unlink", "stamp", "timer", "ruler", "border-none", "border-outside", "border-thick", "align-top", "align-middle", "align-bottom", "outdent", "indent"] },
  { title: "Numbers", names: ["currency", "percent", "comma", "decimal-add", "decimal-remove", "fx", "theta", "equation", "symbol", "calculator", "coins", "subtotal", "fill-down", "relative"] },
  { title: "Sheet data", names: ["conditional", "table-style", "cell-style", "sort-filter", "sort-asc", "sort-desc", "pivot-table", "chart-pie", "chart-scatter", "sparkline", "trace-cells", "duplicates", "freeze", "gridlines"] },
  { title: "Pages", names: ["orientation", "page-layout", "page-break", "note", "text-box", "word-art", "columns", "spell", "margins", "orient", "sheet-rtl", "print-area", "page-header", "page-footer"] },
  { title: "Playback tools", names: ["button", "page-number", "page-count", "analysis", "macro", "record", "step", "run-to", "loop", "step-back", "first-frame", "last-frame", "mark-in", "mark-out"] },
  { title: "3D forms", names: ["sphere", "cylinder", "cone", "torus", "plane", "capsule", "pyramid", "mesh", "wireframe", "axes", "material", "light", "scene-camera", "origin"] },
  { title: "3D editing", names: ["sculpt", "clay", "inflate", "smooth", "flatten", "pinch", "crease", "drag", "simplify", "pose", "rig", "bone", "balance", "settle"] },
  { title: "3D view", names: ["orbit", "pan-camera", "dolly", "perspective", "orthographic", "face-select", "vertex-select", "edge-select", "extrude", "subdivide", "bevel", "mirror", "camera-target", "mesh-open"] },
  { title: "Web", names: ["rotate-device", "new-tab", "tab-group", "tab-audio", "browser-history", "bookmark-add", "screen-size", "web-inspect", "browser-tabs", "address-bar", "private-tab", "annotation", "screenshot", "broken-page"] },
  { title: "Timeline", names: ["timeline", "sequence", "track-forward", "track-back", "ripple", "rolling", "rate-stretch", "razor", "slip", "slide-clip", "timeline-insert", "timeline-overwrite", "clip-lift", "clip-extract"] },
  { title: "Motion", names: ["keyframe", "keyframe-graph", "ease-in", "ease-out", "motion-path", "motion-blur", "motion-track", "frame-blend", "pick-whip", "mask-feather", "anchor-point", "composition", "layer-text", "layer-shape"] },
  { title: "Video", names: ["captions", "subtitles", "audio-track", "film-strip", "media-marker", "magnet", "media-offline", "trim-clip", "voice-wave", "region-select", "checker", "slate", "video-add", "audio-mix"] },
  { title: "Photos", names: ["photo-add", "photo-compare", "tone-curve", "exposure", "contrast", "white-balance", "colour-channel", "subject-select", "sky-select", "colour-invert", "photo-stack", "photo-backup", "photo-develop", "film-negative"] },
  { title: "Typography", names: ["font-increase", "font-decrease", "change-case", "clear-format", "super-text", "sub-text", "line-spacing", "letter-spacing", "paragraph", "list-numbers", "add-comment", "remove-comment", "format-painter", "vertical-text"] },
  { title: "Slides", names: ["add-slide", "slide-layout", "duplicate-slide", "delete-slide", "hide-slide", "presenter-view", "speaker-notes", "bring-forward", "send-backward", "slide-transition", "play-from-here", "slide-master", "slide-duration", "slide-size"] },
  { title: "PDF", names: ["signature", "form-field", "page-add", "page-remove", "scan-text", "document-lock", "document-search", "document-merge", "redact", "page-rotate", "file-pick", "stamp-check", "bookmark-list", "reading-mode"] },
  { title: "Devices and tabs", names: ["tablet", "portrait", "landscape", "screen-share", "cast", "tab-pin", "tab-close", "tab-restore", "bookmark-remove", "open-browser", "website-lock", "device-console", "device-connect", "web-panel"] },
  { title: "Vector tools", names: ["magic-wand", "pen-add", "pen-remove", "edit-node", "curvature", "spiral", "polar-grid", "three-point-arc", "direct-select", "join", "shear", "warp", "spray-symbol", "dimension"] },
  { title: "Review", names: ["accessibility", "add-note", "comment-next", "comment-previous", "track-changes", "citation", "mail-merge", "find-replace", "alt-text", "line-numbers", "footnote", "word-count", "watermark", "page-fit"] },
  { title: "Filters", names: ["magic-erase", "filter-grain", "filter-blur", "filter-sharpen", "filter-vignette", "filter-detail", "clone-tool", "healing-brush", "redness", "photo-flag", "photo-reject", "colour-wheels", "saturation", "adjust-hue"] },
  { title: "Illustration", names: ["shape-triangle", "shape-diamond", "shape-arc", "shape-hexagon", "polar-star", "objects-on-path", "pen-path", "mirror-cut", "shape-offset", "pattern-repeat", "vector-text", "chart-area", "chart-radar", "chart-stack"] },
  { title: "Development", names: ["repository", "worktree", "branch-add", "branch-remove", "merge-conflict", "extensions", "binary", "markdown", "json", "code-review", "terminal-lock", "issue", "lightbulb", "bell-off"] },
  { title: "Debugging", names: ["debug", "breakpoint", "breakpoint-if", "breakpoint-log", "debug-into", "debug-out", "debug-over", "debug-back", "debug-restart", "debug-disconnect", "run-all", "run-coverage", "test-stop", "pulse"] },
  { title: "Code symbols", names: ["brackets", "snippet", "number-sign", "letter-string", "boolean", "regex", "whole-word", "white-space", "new-line", "tab-key", "at-sign", "project", "remote", "hierarchy"] },
  { title: "Feedback", names: ["like", "dislike", "neutral", "sad", "upset", "rating", "award", "announcement", "inbox", "sign-in", "sign-out", "call", "gift", "coffee"] },
  { title: "Utilities", names: ["wallet", "more-vertical", "inputs", "chart-bar", "left-circle", "right-circle", "map", "fold-page", "unarchive", "game", "vr", "music-keys", "briefcase", "shirt"] },
  { title: "File types", names: ["file-video", "file-audio", "file-font", "file-config", "file-markup", "file-style", "file-script", "file-data", "file-model", "file-test", "file-license", "file-check", "file-remove", "file-link"] },
  { title: "Selection", names: ["group-select", "lasso-enclose", "quick-pen", "type-area", "vertical-area", "vertical-path", "touch-type", "ellipse", "circle-path", "flare", "blob-brush", "shaper", "smooth-path", "erase-path"] },
  { title: "Distortion", names: ["knife", "line-cut", "box-cut", "reshape", "twirl", "pucker", "bloat", "scallop", "crystallize", "wrinkle", "free-transform", "fill-area", "live-select", "perspective-pick"] },
  { title: "Symbol tools", names: ["symbol-shift", "symbol-tighten", "symbol-size", "symbol-spin", "symbol-tint", "symbol-fade", "symbol-style", "chart-bar-stack", "slice-select", "print-tiles", "rotate-view", "artboard", "mesh-gradient", "path-contour"] },
  { title: "Clip editing", names: ["previous-edit", "next-edit", "go-in", "go-out", "remix", "sync-lock", "nest", "proxy", "mask-back", "mask-forward", "mask-back-one", "mask-forward-one", "automate", "sort-media"] },
  { title: "Layer tools", names: ["roto-brush", "refine-edge", "object-matte", "puppet-bend", "puppet-firm", "puppet-overlap", "shy", "solo", "layer-quality", "adjustment", "draft", "solid", "null-object", "comp-add"] },
  { title: "Photo library", names: ["album", "smart-album", "photo-survey", "photo-preset", "before-after", "mask-linear", "mask-radial", "grade-shadows", "grade-midtones", "grade-highlights", "face-region", "virtual-copy", "aperture", "histogram"] },
  { title: "Documents", names: ["cover-page", "shape-add", "draw-table", "drop-cap", "dictionary", "contents", "bibliography", "endnote", "heading", "form-repeat", "caption", "ink-to-text", "ink-to-shape", "ink-to-math"] },
  { title: "Table editing", names: ["delete-table", "split-cells", "split-table", "repeat-header", "select-table", "insert-above", "insert-below", "insert-left", "insert-right", "row-height", "column-width", "chart-data", "chart-swap", "cell-margins"] },
  { title: "Writing", names: ["space-before", "space-after", "compare", "cross-reference", "merge-field", "hyphenation", "list-multilevel", "text-outline", "text-shadow", "text-ltr", "text-rtl", "text-link", "text-select", "comment-quote"] },
  { title: "Presenting", names: ["animate-in", "animate-out", "emphasis", "animation-pane", "rehearse", "coach", "cameo", "screen-record", "bring-front", "send-back", "reset-slide", "slide-sorter", "outline-view", "handout"] },
  { title: "Browser controls", names: ["browser-refresh", "stop-loading", "page-find", "site-options", "tab-muted", "pop-out", "pop-up-blocked", "downloads", "reader", "picture-in-picture", "cookie", "page-translate", "screen-control", "responsive"] },
  { title: "3D surfaces", names: ["uv-map", "uv-unwrap", "normal-map", "texture", "roughness", "metal", "emission", "surface-paint", "skeleton", "ik-chain", "weight-paint", "axis-lock", "loop-cut", "mesh-weld"] },
  { title: "Directions", names: ["chevrons-right", "chevrons-up", "chevrons-down", "rotate-right", "arrow-up-left", "arrow-down-right", "arrow-down-left", "swap-vertical", "call-in", "call-out", "text-flow", "align-start", "align-end", "switch-windows"] },
  { title: "Tone controls", names: ["monochrome", "colour-lookup", "levels", "colour-balance", "vibrance", "photo-filter", "posterize", "selective-colour", "threshold", "gradient-map", "brush-clean", "brush-replace", "gradient-reflect", "smart-filters"] },
  { title: "Crop and mirror", names: ["crop-thirds", "crop-grid", "crop-diagonal", "crop-triangle", "crop-golden", "crop-spiral", "mirror-across", "mirror-upright", "mirror-diagonal", "mirror-both", "scale-width", "scale-height", "skew-width", "skew-height"] },
  { title: "Align and split", names: ["spread-left", "spread-right", "spread-top", "spread-bottom", "spread-x", "spread-y", "gap-x", "gap-y", "cross-split", "split-across", "split-upright", "toggle-off", "toggle-on", "detach-panel"] },
  { title: "Stroke and path", names: ["cap-butt", "cap-round", "cap-square", "join-miter", "join-round", "join-bevel", "stroke-inset", "stroke-centre", "stroke-outset", "dash-exact", "dash-corners", "route-straight", "route-elbow", "route-curve"] },
  { title: "Type and masks", names: ["marquee-oval", "marquee-box", "marquee-column", "marquee-row", "magnetic-lasso", "object-select", "background-erase", "type-mask", "type-mask-vertical", "ligature", "all-caps", "small-caps", "paragraph-left", "paragraph-right"] },
  { title: "Keyframes", names: ["key-linear", "key-auto", "key-continuous", "key-hold", "key-bezier", "key-previous", "key-next", "key-ease", "key-ease-in", "key-ease-out", "play-range", "step-forward", "track-keyframes", "voice-over"] },
  { title: "Live data", names: ["partly-cloudy", "rain", "snowflake", "wind", "thermometer", "candlestick", "exchange", "bank", "payment-card", "parcel", "ticket", "scoreboard", "calendar-check", "shopping-bag"] },
  { title: "Font detail", names: ["character-border", "enclose-character", "phonetic-guide", "type-effects", "double-strike", "double-underline", "wavy-underline", "dotted-underline", "word-spacing", "letter-width", "highlight-off", "font-replace", "font-missing", "dialog-launcher"] },
];
const labels: Partial<Record<MossIconName, string>> = {
  json: "JSON", pdf: "PDF", vr: "VR", wifi: "Wi-Fi", "wifi-off": "Wi-Fi off", "uv-map": "UV map",
  "uv-unwrap": "UV unwrap", "ik-chain": "IK chain", "text-rtl": "Right to left", "text-ltr": "Left to right",
  "sheet-rtl": "Sheet RTL", "fx": "Function", "chart-bar-stack": "Stacked bars", "comp-add": "New composition",
  "corner-tl": "Top left", "corner-tr": "Top right", "corner-br": "Bottom right", "corner-bl": "Bottom left",
  "puppet-firm": "Puppet stiffness",
  "enclose-character": "Enclosed letter", "character-border": "Letter border", "sub-text": "Subscript", "super-text": "Superscript",
  "pop-up-blocked": "Block pop-ups",
};
const label = (name: MossIconName) => labels[name] ?? name.charAt(0).toUpperCase() + name.slice(1).replaceAll("-", " ");

// One overview for choosing a name, followed by proof pages with a column for each real control size.
// The browser captures the actual vector at every size and prints both the CSS and device pixel versions.
function Overview() {
  return (
    <div data-icon-sheet="all" style={letters}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", borderBottom: rule, paddingBottom: 16 }}>
        <strong style={{ fontSize: 20 }}>MOSS icons</strong>
        <span style={{ fontSize: 13, color: muted }}>{families.flatMap(group => group.names).length} drawings · 32 and 18 px</span>
      </div>
      {families.map(({ title, names }) => (
        <div key={title} style={{ display: "grid", gridTemplateColumns: "120px repeat(14, 92px)", alignItems: "center", borderBottom: rule, minHeight: 62 }}>
          <strong style={{ fontSize: 13, fontWeight: 600 }}>{title}</strong>
          {names.map(name => (
            <div key={name} style={{ textAlign: "center", minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
                <span data-icon-masters="" style={{ display: "flex" }}><MossIcon name={name} size={32} /></span>
                <MossIcon name={name} size={18} />
              </div>
              <div style={{ marginTop: 4, color: muted, fontSize: 10, lineHeight: "12px", overflowWrap: "anywhere" }}>{label(name)}</div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function Proof({ names, title }: { names: readonly MossIconName[]; title: string }) {
  return (
    <div data-icon-sheet="sizes" style={letters}>
      <div style={{ ...row, paddingBottom: 16, fontSize: 12, color: muted }}>
        <strong style={{ justifySelf: "start", fontSize: 16, color: "var(--moss-color-text)" }}>{title}</strong>
        {sizesInUse.map(size => <span key={size}>{size}</span>)}
      </div>
      {names.map(name => (
        <div key={name} style={{ ...row, height: 70, borderTop: rule }}>
          <span style={{ justifySelf: "start", fontSize: 13 }}>{label(name)}</span>
          {sizesInUse.map(size => (
            <span key={size} style={{ display: "flex" }} data-icon-masters={size === 48 ? "" : undefined}>
              <MossIcon name={name} size={size} />
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

const toolSets = [
  ["attach_environment", "Attach", "Environments and transfers"],
  ["Read", "Terminal", "Commands, reads and edits"],
  ["mcp__moss__Browser", "Computer use", "Screens and browsers"],
] as const;
const moreTools = [
  ["WebSearch", "Web search"], ["Glossary", "Glossary"], ["ToolSearch", "Tool search"], ["Memory", "Memory"],
  ["Skill", "Skills"], ["TaskList", "Tasks"], ["ReportFindings", "Review"], ["EnterWorktree", "Worktrees"],
  ["Agent", "Agent"], ["SpawnSession", "Delegate"], ["Workflow", "Workflows"], ["routine", "Routines"],
  ["send_message", "Messages"], ["AskUserQuestion", "Questions"], ["ReadNotifications", "Notices"], ["RequestAccess", "Access"],
  ["OfficeOpen", "Office"], ["mcp__moss__office__docs", "Documents"], ["mcp__moss__office__sheets", "Sheets"],
  ["mcp__moss__office__slides", "Slides"], ["PDF", "PDF"], ["CreativeOpen", "Design"], ["Vector", "Vector"], ["LibraryAdd", "Photos"],
  ["MediaExecute", "Video"], ["Motion", "Motion"], ["scene_add", "3D"], ["mochi_describe", "Mochi Maker"],
  ["PreviewLaunch", "Preview"], ["ImageGen", "Image creation"], ["view_image", "Images"], ["speak", "Voice"],
  ["set_mood", "Mood"], ["toggle_outfit", "Character"], ["set_expression", "Expressions"], ["celebrate", "Celebrate"],
  ["mcp__sample__run", "Plugins"], ["other", "Other tools"],
] as const;

/** The same running components as a conversation, with resting controls below for comparison. */
function ToolSets() {
  return (
    <div data-icon-sheet="tool-motion" style={letters}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", paddingBottom: 16, borderBottom: rule }}>
        <strong style={{ fontSize: 18 }}>Tool calls</strong>
        <span style={{ fontSize: 12, color: muted }}>Running · 56, 20 and 16 px</span>
      </div>
      <div data-tool-groups="" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", padding: "22px 0 12px" }}>
        {toolSets.map(([wire, title, caption]) => (
          <div key={wire} style={{ display: "grid", justifyItems: "center", gap: 5 }}>
            <ToolIcon name={toolIcon(wire)} size={56} running />
            <strong style={{ fontSize: 15, marginTop: 6 }}>{title}</strong>
            <span style={{ color: muted, fontSize: 12 }}>{caption}</span>
            <div style={{ marginTop: 10, display: "flex", gap: 14, alignItems: "center" }}>
              <ToolIcon name={toolIcon(wire)} size={20} running />
              <ToolIcon name={toolIcon(wire)} size={16} running />
            </div>
          </div>
        ))}
      </div>
      <div data-terminal-example="" style={{ width: 198, height: 39, margin: "0 auto 12px", display: "flex", gap: 10,
        paddingLeft: 12, boxSizing: "border-box", alignItems: "center", fontSize: 16, whiteSpace: "nowrap", color: muted }}>
        <span style={{ display: "flex", flex: "0 0 16px", width: 16, height: 16 }}>
          <ToolIcon name="terminal" size={16} running />
        </span>
        <span>Reading a file</span>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", borderTop: rule, paddingTop: 18, rowGap: 18 }}>
        {moreTools.map(([wire, label]) => (
          <div key={wire} style={{ width: "12.5%", display: "grid", justifyItems: "center", gap: 6 }}>
            <span data-icon-masters="" style={{ display: "flex" }}><ToolIcon name={toolIcon(wire)} size={24} running={false} /></span>
            <span style={{ color: muted, fontSize: 11 }}>{label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// Panel references are an inventory of available artwork. A separate picture of the running
// editor shows which version of its toolbar is installed.
const kit = families.flatMap(f => f.names);
function controlNames(names: readonly string[], priority: readonly MossIconName[] = []) {
  // A control that shows a drawing filled (`star:filled`) is that drawing here.
  const wanted = new Set([...priority, ...names.map(name => name.replace(/:filled$/, ""))]);
  const all = [...new Set([...priority, ...kit.filter(name => wanted.has(name))])];
  if (all.length !== wanted.size) throw new Error("Missing MOSS panel drawing");
  return all;
}

function built(editor: keyof typeof builds) {
  const commands: Record<string, string | Record<string, string>> = builds[editor];
  return Object.values(commands).flatMap(v => typeof v === "string" ? [v] : Object.values(v));
}
const rowsOf = (...titles: string[]) => families.filter(f => titles.includes(f.title)).flatMap(f => f.names);

const guides = {
  wordcraft: ["file-text", "Documents", "Writing", "Typography", "Review"],
  deckcraft: ["slides", "Slides", "Presenting"],
  vectorcraft: ["vector", "Drawing", "Vector tools", "Illustration", "Selection", "Distortion", "Symbol tools"],
  pdfcraft: ["pdf", "PDF", "Review"],
  photocraft: ["image", "Type and masks", "Crop and mirror", "Drawing", "Colour"],
  lightcraft: ["photos", "Photos", "Photo library", "Filters"],
  filmcraft: ["video", "Timeline", "Clip editing", "Video"],
  effectcraft: ["motion", "Motion", "Layer tools"],
} satisfies Record<keyof typeof downloads, [MossIconName, ...string[]]>;

const fontCommands = new Map<string, MossIconName>();
for (const [drawing, keys] of Object.entries(downloads.wordcraft.controls)) {
  for (const key of keys) fontCommands.set(key, drawing as MossIconName);
}
const fontRows = downloads.wordcraft.fontRows.map(row => row.map(key => {
  const name = fontCommands.get(key);
  if (!name || !kit.includes(name)) throw new Error("Missing MOSS font control for " + key);
  return name;
}));

// The same frame and two sizes across the core and type controls. Keeping the
// reference marks in the picture makes optical width and corner shape comparable.
const comparisons = [
  ["sidebar", "list", "search", "attach", "folder", "chat", "terminal", "browser"],
  ["font-increase", "font-decrease", "change-case", "clear-format", "phonetic-guide", "bold", "italic", "underline"],
  ["strikethrough", "sub-text", "super-text", "character-border", "enclose-character", "type-effects", "highlighter", "text-color"],
] as const satisfies readonly (readonly MossIconName[])[];

function TypeComparison() {
  const titles = ["Core controls", "Font controls", "Character styles"];
  return <div data-type-comparison="" style={{ ...letters, width: 864, margin: "0 auto", padding: "8px 0 16px" }}>
    {comparisons.map((names, i) => <div key={i} style={{ borderBottom: rule, padding: "18px 0" }}>
      <div style={{ display: "flex", padding: "0 16px 16px", alignItems: "baseline", gap: 12 }}>
        <strong style={{ fontSize: 15 }}>{titles[i]}</strong>
        <span style={{ fontSize: 13, color: muted }}>40 and 18 px</span>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(8, 1fr)" }}>
        {names.map(name => <div key={name} style={{ display: "grid", justifyItems: "center", gap: 10 }}>
          <MossIcon name={name} size={40} />
          <MossIcon name={name} size={18} />
          <span style={{ fontSize: 11, color: muted }}>{label(name)}</span>
        </div>)}
      </div>
    </div>)}
  </div>;
}

const vectorKeys = new Map<string, string>(Object.entries(shared));
for (const [drawing, keys] of Object.entries(downloads.vectorcraft.controls)) {
  for (const key of keys) vectorKeys.set(key, drawing);
}
const vectorLabels = ["Color", "Color Guide", "Swatches", "Brushes", "Symbols", "Pattern Options", "Stroke", "Gradient", "Transparency", "Appearance", "Graphic Styles", "Artboards", "Transform", "Align", "Pathfinder", "Character", "Paragraph", "Glyphs", "History", "Actions", "Info", "Navigator"];
const vectorColumn = downloads.vectorcraft.rail.map((key, index) => {
  const name = vectorKeys.get(key) as MossIconName | undefined;
  if (!name || !kit.includes(name)) throw new Error("Missing MOSS Vector panel icon for " + key);
  return { name, title: vectorLabels[index] };
});

export const panelSheets = [
  { id: "shared", title: "Shared editor controls", mark: "controls", names: controlNames(Object.values(shared)) },
  { id: "design", title: "Design", mark: "design", names: controlNames(built("figcraft"), ["move", "frame", "vector", "pen-path", "type", "image", "component", "layers", "tools", "chat"]) },
  { id: "sheets", title: "Sheets", mark: "sheet", names: controlNames(built("gridcraft"), ["save", "undo", "redo", "bold", "italic", "underline", "text-color", "fill-color", "align-left", "align-center", "align-right", "wrap-text"]) },
  ...(Object.keys(guides) as (keyof typeof guides)[]).map(id => {
    const [mark, ...first] = guides[id];
    const panel = downloads[id];
    const priority = rowsOf(...first).filter(name => Object.hasOwn(panel.controls, name));
    if (id === "vectorcraft") priority.unshift(...vectorColumn.map(icon => icon.name));
    if (id === "wordcraft") priority.unshift(...fontRows.flat());
    return { id, title: panel.panel, mark, names: controlNames(Object.keys(panel.controls), priority) };
  }),
  { id: "scene", title: "3D", mark: "cube", names: controlNames(rowsOf("3D forms", "3D editing", "3D view", "3D surfaces"),
      ["cube", "sphere", "cylinder", "cone", "torus", "plane", "move", "rotate", "scale", "sculpt", "pose", "fit", "group", "eye", "eye-off", "close", "folder-open", "save-as", "export-file"]) },
  { id: "browser", title: "Browser", mark: "browser", names: controlNames(rowsOf("Web", "Devices and tabs", "Browser controls"),
      ["browser", "arrow-left", "arrow-right", "refresh", "close", "plus", "phone", "tablet", "monitor", "fit", "rotate-device", "pointer", "pencil", "square", "type", "alert", "spinner", "pause", "play", "computer-use"]) },
] satisfies { id: string; title: string; mark: MossIconName; names: MossIconName[] }[];

function PanelReference({ panel }: { panel: (typeof panelSheets)[number] }) {
  return (
    <div data-icon-sheet="panel" data-panel-icons={panel.id} style={letters}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, borderBottom: rule, paddingBottom: 16 }}>
        <MossIcon name={panel.mark} size={36} />
        <strong style={{ fontSize: 20, fontWeight: 600 }}>{panel.title}</strong>
        <span style={{ marginLeft: "auto", fontSize: 13, color: muted }}>{panel.names.length} drawings · 24 and 16 px</span>
      </div>
      {panel.id === "wordcraft" && <div style={{ borderBottom: rule }}>
        <TypeComparison />
        <div data-font-group="" style={{ ...letters, width: 720, boxSizing: "border-box", padding: "20px 24px", margin: "0 auto" }}>
          <strong style={{ fontSize: 15 }}>Documents · Font controls</strong>
          {fontRows.map((row, i) => <div key={i} style={{ display: "flex", alignItems: "center", gap: 18, marginTop: 16 }}>
            {row.map((name, j) => <div key={j} style={{ display: "flex", alignItems: "center", gap: 12 }}>
              {i === 0 && j < 2 && <span style={{ color: muted, fontSize: 15, minWidth: j === 0 ? 110 : 28 }}>{j === 0 ? "Font" : "20"}</span>}
              <MossIcon name={name} size={28} />
            </div>)}
          </div>)}
        </div>
      </div>}
      {panel.id === "vectorcraft" && <div data-vector-column="" style={{ ...letters, padding: "22px 0", borderBottom: rule }}>
        <strong style={{ fontSize: 15 }}>Vector · Right panel in order</strong>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(11, 1fr)", rowGap: 18, marginTop: 18 }}>
          {vectorColumn.map(({ name, title }) => <div key={name} style={{ display: "grid", justifyItems: "center", gap: 7 }}>
            <MossIcon name={name} size={28} />
            <span style={{ fontSize: 12, color: muted }}>{title}</span>
          </div>)}
        </div>
      </div>}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(12, 1fr)", paddingTop: 16, rowGap: 18 }}>
        {panel.names.map(name => <div key={name} style={{ textAlign: "center", minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 9 }}>
            <span data-icon-masters="" style={{ display: "flex" }}><MossIcon name={name} size={24} /></span>
            <MossIcon name={name} size={16} />
          </div>
          <div style={{ marginTop: 5, color: muted, fontSize: 11, lineHeight: "13px", overflowWrap: "anywhere" }}>{label(name)}</div>
        </div>)}
      </div>
    </div>
  );
}

export const iconSheets: Story[] = [
  { id: "icons/objects", title: "MOSS icons", width: 744, subject: "[data-icon-sheet]", render: () => <Sheet /> },
  { id: "icons/tool-motion", title: "MOSS tool calls", width: 744, subject: "[data-icon-sheet]", render: () => <ToolSets /> },
  { id: "icons/all", title: "All MOSS icons", width: 1456, subject: "[data-icon-sheet]", render: () => <Overview /> },
  ...families.map(({ title, names }, i) => ({
    id: `icons/sizes-${String(i + 1).padStart(2, "0")}`, title: `MOSS icons at control sizes · ${title}`,
    width: rowWidth, subject: "[data-icon-sheet]", render: () => <Proof names={names} title={title} />,
  })),
  ...panelSheets.map(panel => ({
    id: `icons/panel-${panel.id}`, title: `MOSS drawings · ${panel.title}`,
    width: 1248, subject: "[data-icon-sheet]", render: () => <PanelReference panel={panel} />,
  })),
];
