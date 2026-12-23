// Every composer state the gallery shows.
import { useState, type ReactNode } from "react";
import { Composer } from "../client/Composer";
import { IconMic } from "../client/icons";
import { MOSS_LEVELS, DEFAULT_LEVEL } from "../client/levels";
import type { SlashCommand } from "../client/slash";
import type { ComposerAttachment, ComposerLevel, ComposerModelChoice, ComposerProps, ComposerSlash } from "../client/types";
import { CURRENT_MODELS } from "./current-models";
import type { Story } from "./story";

const noop = () => undefined;

export const MODELS: ComposerModelChoice = {
  model: "openai/gpt-6",
  effort: "medium",
  models: [
    { id: "openai/gpt-6", label: "GPT-6", detail: "OpenAI" },
    { id: "xai/grok-5", label: "Grok 5", detail: "xAI" },
    { id: "moonshot/kimi-k3", label: "Kimi K3", detail: "Moonshot" },
    { id: "studio/qwen-4", label: "Qwen 4", detail: "On Studio" },
  ],
  efforts: ["low", "medium", "high", "max"],
  onChange: noop,
};

export const LEVEL: ComposerLevel = { computer: "Studio", level: DEFAULT_LEVEL, levels: MOSS_LEVELS, onRequest: noop };

function swatch(a: string, b: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="56" height="56"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="56" height="56" fill="url(#g)"/></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export const ATTACHMENTS: ComposerAttachment[] = [
  { id: "a1", kind: "image", name: "island-a.png", path: "home/Studio/Desktop/island-a.png", previewUrl: swatch("#8ccbf0", "#2b5d7d") },
  { id: "a2", kind: "image", name: "island-b.png", path: "home/Studio/Desktop/island-b.png", previewUrl: swatch("#f3c4d8", "#7d2b55") },
  { id: "a3", kind: "file", name: "notes-from-the-design-review.md", path: "home/Studio/Desktop/notes-from-the-design-review.md" },
];

/** Commands the slash menu stories list: the bot's own plugin's, then others', two sharing a short name. */
export const COMMANDS: SlashCommand[] = [
  { name: "alpha.pose", pluginId: "alpha", pluginName: "Alpha", description: "Strike a pose on the stage", own: true },
  { name: "tarot.draw", pluginId: "tarot", pluginName: "Tarot", description: "Draw cards for a reading", args: { type: "object", properties: { cards: { type: "string" } } }, own: false },
  { name: "paint.draw", pluginId: "paint", pluginName: "Paint", description: "Sketch what you describe", args: { type: "string" }, own: false },
  { name: "weather.today", pluginId: "weather", pluginName: "Weather", description: "Today's forecast where you are", own: false },
];

const slashOf = (result?: ComposerSlash["result"]): ComposerSlash => ({ commands: COMMANDS, onOpen: noop, onRun: noop, onDismissResult: noop, ...(result ? { result } : {}) });

/** A composer holding its own draft, so the gallery page can be typed into. */
function Demo(props: Partial<ComposerProps> & { initial?: string }) {
  const [value, setValue] = useState(props.initial ?? "");
  const [attachments, setAttachments] = useState(props.attachments ?? []);
  return (
    <Composer
      botName="Alpha"
      value={value}
      onChange={setValue}
      onSend={() => setValue("")}
      onAttach={noop}
      onRemoveAttachment={(id) => setAttachments((all) => all.filter((a) => a.id !== id))}
      onAddFiles={noop}
      onStop={noop}
      model={MODELS}
      level={LEVEL}
      {...props}
      attachments={attachments}
    />
  );
}

/** The composer at the bottom of a frame, where it lives. */
function Bottom({ children }: { children: ReactNode }) {
  return <div style={{ display: "flex", flexDirection: "column", justifyContent: "flex-end", height: "100%" }}>{children}</div>;
}

const many: ComposerAttachment[] = Array.from({ length: 21 }, (_, i) => ({ id: `m${i}`, kind: "file", name: `scan-${i + 1}.pdf` }));

export const stories: Story[] = [
  { id: "composer/empty", title: "Empty", render: () => <Demo /> },
  {
    id: "composer/microphone",
    title: "Nothing typed: the microphone alone",
    notes: "A voice plugin's button, handed to the composer as its microphone: with nothing to send it stands alone, and the first word or picture brings Send beside it.",
    render: () => (
      <Demo
        mic={
          <button type="button" className="cl-composer__icon-button" aria-label="Hold to talk" title="Hold to talk">
            <IconMic />
          </button>
        }
      />
    ),
  },
  {
    id: "composer/draft",
    title: "A draft over several lines",
    render: () => <Demo initial={"Can you look at the island tab?\nThe badge overlaps the notch on the 14-inch screen,\nand the Usage tab still shows yesterday."} />,
  },
  {
    id: "composer/focused",
    title: "The field focused",
    notes: "A text field shows its caret and no rectangle; the box around it makes its own 1 px edge a little stronger.",
    render: () => (
      <div style={{ display: "contents" }} data-act={JSON.stringify({ kind: "focus", target: ".cl-composer__field" })}>
        <Demo initial="Can you look at the island tab?" />
      </div>
    ),
  },
  { id: "composer/attachments", title: "Images and a file attached", render: () => <Demo initial="Which of these reads better?" attachments={ATTACHMENTS} /> },
  { id: "composer/too-many", title: "Too many attachments", render: () => <Demo attachments={many} /> },
  { id: "composer/running", title: "While the bot works, nothing typed", notes: "The square stops the turn.", render: () => <Demo running /> },
  {
    id: "composer/running-draft",
    title: "While the bot works, with a draft",
    notes: "Sending interrupts at once; Stop stands beside it.",
    render: () => <Demo running initial="Actually, use the staging database." />,
  },
  {
    id: "composer/asleep",
    title: "The bot is asleep",
    notes: "No environment running the bot can be reached: the draft stays and sending waits.",
    render: () => <Demo initial="Remind me to call the bank tomorrow." asleep={{ reason: "Studio can't be reached" }} />,
  },
  {
    id: "composer/model-menu",
    title: "Picking the model and effort",
    notes: "The menu opens inside the composer, above the box: it never lies over the conversation, where a card's buttons may sit. The next turn uses the choice.",
    render: () => (
      <Bottom>
        <Demo initialMenu="model" />
      </Bottom>
    ),
  },
  {
    id: "composer/model-menu-today",
    title: "Picking among the models of today",
    notes: "Each family's current models first, in its own order, then the older ones by version.",
    render: () => (
      <Bottom>
        <Demo initialMenu="model" model={{ model: "anthropic/claude-opus-5-6", effort: "medium", models: CURRENT_MODELS, efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium", onChange: noop }} />
      </Bottom>
    ),
  },
  {
    id: "composer/level-own",
    title: "A session with a level of its own",
    notes: "The words stand in a box in the warning colour, with a cross that follows the environment again; the menu's last row does the same. Without one of its own the level is plain words.",
    render: () => (
      <Bottom>
        <Demo level={{ ...LEVEL, level: "accept-edits", follows: "ask-risky", onRequest: noop }} initialMenu="level" />
      </Bottom>
    ),
  },
  {
    id: "composer/level-menu",
    title: "Picking the approval level",
    notes: "MOSS's five levels (spec §9.1) on Studio, ask-when-risky the default; MOSS asks before Fully automatic.",
    render: () => (
      <Bottom>
        <Demo initialMenu="level" />
      </Bottom>
    ),
  },
  {
    id: "composer/environment-menu",
    title: "Going on in another environment",
    notes: "A press on the environment under the box: where the session works, the others with Continue on, and one that is off, greyed.",
    render: () => (
      <Bottom>
        <Demo place={{ folder: { name: "web-app", path: "home/Studio/work/web-app" }, computer: { name: "Studio" }, branch: "main" }} initialMenu="environment"
          environments={{ others: [{ name: "Laptop" }, { name: "Workshop", hasDisplay: false }, { name: "Attic", hasDisplay: false, off: "Off" }], onContinue: noop, onNew: noop }} />
      </Bottom>
    ),
  },
  {
    id: "composer/place",
    title: "Where the session works",
    notes: "The folder and the environment stand at the start of the row under the box, the model and the level at its end.",
    render: () => (
      <Bottom>
        <Demo place={{ folder: { name: "web-app", path: "home/Studio/work/web-app" }, computer: { name: "Studio" } }} attachments={ATTACHMENTS} initial="Which of these reads better?" />
      </Bottom>
    ),
  },
  {
    id: "composer/attached",
    title: "Attached to another environment",
    notes: "A coding session attached to Laptop (not this environment, Studio) says so in the controls row, with the environment's kind icon. A press lists the environments, read-only: the agent attaches, the person watches. Attached here, or by folder, there is no pill.",
    render: () => (
      <Bottom>
        <Demo attached={{ name: "Laptop", computers: [{ name: "Studio", here: true }, { name: "Laptop", attached: true }] }} />
      </Bottom>
    ),
  },
  {
    id: "composer/slash-menu",
    title: "Typing / lists the plugins' commands",
    notes: "The bot's own plugin's commands come first; two commands with one short name show by their full names. Enter runs the one picked with the rest of the line, for that plugin only.",
    render: () => (
      <Bottom>
        <Demo initial="/" slash={slashOf()} />
      </Bottom>
    ),
  },
  {
    id: "composer/slash-filtered",
    title: "The slash menu, filtered as you type",
    render: () => (
      <Bottom>
        <Demo initial="/dr three cards" slash={slashOf()} />
      </Bottom>
    ),
  },
  {
    id: "composer/slash-result",
    title: "A command's result, and a refusal",
    notes: "One small row above the box, until dismissed. It stays in the composer: the bot never reads it.",
    render: () => (
      <Bottom>
        <Demo slash={slashOf({ name: "tarot.draw", text: "The Moon, the Star, the Tower", refused: false })} />
        <Demo slash={slashOf({ name: "weather.today", text: "weather.today: args at /city fail \"required\"", refused: true })} />
      </Bottom>
    ),
  },
  {
    id: "composer/card-pending",
    title: "While a card waits",
    notes: "With a sealed card in the conversation, the pills wait and no menu opens.",
    render: () => <Demo cardPending running initial="" />,
  },
  {
    id: "composer/minimal",
    title: "With no attach, model or level",
    notes: "A bot in a host that offers nothing else, with no button of a plugin's own.",
    render: () => <Demo model={undefined} level={undefined} onAttach={undefined} />,
  },
  {
    id: "composer/replaced-action",
    title: "A plugin dressing one button",
    notes: "composer.action in use: a plugin's own button added, attach hidden.",
    render: () => (
      <Demo
        renderAction={(id, standard) => (id === "attach" ? null : standard)}
        added={
          <button type="button" className="story-suggest">
            ✦ Suggest
          </button>
        }
      />
    ),
  },
];
