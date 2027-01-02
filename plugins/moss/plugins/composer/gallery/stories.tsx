// Every composer state the gallery shows.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Composer } from "../client/Composer";
import { IconMic } from "../client/icons";
import { MOSS_LEVELS, DEFAULT_LEVEL, PLAN_LEVEL } from "../client/levels";
import type { SlashCommand } from "../client/slash";
import type { SlashEntry } from "../client/slash-rows";
import type { ComposerAttachment, ComposerContext, ComposerLevel, ComposerModelChoice, ComposerProps, ComposerSlash, ComposerTalkNow } from "../client/types";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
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

/** What the browser panel cuts out of a page: a button. */
const PART_PICTURE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="154" height="66"><rect width="154" height="66" fill="#fff"/><rect x="12" y="12" width="130" height="42" rx="6" fill="#111"/><text x="48" y="38" font-size="15" font-family="sans-serif" fill="#fff">Sign up</text></svg>')}`;

export const ATTACHMENTS: ComposerAttachment[] = [
  { id: "a1", kind: "image", name: "sketch-a.png", path: "home/Studio/Desktop/sketch-a.png", previewUrl: swatch("#8ccbf0", "#2b5d7d") },
  { id: "a2", kind: "image", name: "sketch-b.png", path: "home/Studio/Desktop/sketch-b.png", previewUrl: swatch("#f3c4d8", "#7d2b55") },
  { id: "a3", kind: "file", name: "notes-from-the-design-review.md", path: "home/Studio/Desktop/notes-from-the-design-review.md" },
];

/** Commands the slash menu stories list: the bot's own plugin's, then others', two sharing a short name. */
export const COMMANDS: SlashCommand[] = [
  { name: "alpha.pose", pluginId: "alpha", pluginName: "Alpha", description: "Strike a pose on the stage", own: true },
  { name: "tarot.draw", pluginId: "tarot", pluginName: "Tarot", description: "Draw cards for a reading", args: { type: "object", properties: { cards: { type: "string" } } }, own: false },
  { name: "paint.draw", pluginId: "paint", pluginName: "Paint", description: "Sketch what you describe", args: { type: "string" }, own: false },
  { name: "weather.today", pluginId: "weather", pluginName: "Weather", description: "Today's forecast where you are", own: false },
];

const ago = (name: string, about: string) => ({ id: `skill:${name}`, name, about, skill: true, takes: "what it should do", run: noop });
/** What a coding session's agent and MOSS put in the menu. */
const ENTRIES: SlashEntry[] = [
  { id: "compact", name: "compact", title: "Compact session", about: "Free up context by turning the conversation so far into a summary", setting: true, run: noop },
  { id: "diff", name: "diff", about: "What this session changed in its folder", run: noop },
  { id: "tasks", name: "tasks", about: "What runs beside this session", run: noop },
  { id: "agents", name: "agents", about: "The agents this session started", run: noop },
  { id: "terminal", name: "terminal", about: "A terminal in the session's folder", run: noop },
  { id: "btw", name: "btw", about: "Ask something on the side; the conversation doesn't see it", takes: "your question", run: noop },
  { id: "fork", name: "fork", about: "Go on from here in a session of its own", run: noop },
  { id: "rewind", name: "rewind", about: "Take the files back to how they were before one of your messages", choices: () => [{ rows: [] }] },
  { id: "output-style", name: "output-style", about: "How the agent answers: its own way, or one of your styles", choices: () => [{ rows: [] }] },
  { id: "add-dir", name: "add-dir", about: "Give this session another folder to work in", run: noop },
  { id: "copy", name: "copy", about: "Copy the last answer", run: noop },
  { id: "export", name: "export", about: "Save this conversation as a file", run: noop },
  { id: "rename", name: "rename", about: "Give this session another name", takes: "the new name", run: noop },
  { id: "command:commit", name: "commit", about: "Commit what changed with a message", agent: true, whose: "Claude Code", run: noop },
  { id: "command:review", name: "review", about: "Review the changes in the working folder", agent: true, whose: "Claude Code", run: noop },
  { id: "command:init", name: "init", about: "Write a first set of notes on this project", agent: true, whose: "Claude Code", run: noop },
  ago("release-notes", "Write the notes for a release from the commits since the last one"), ago("charts", "Draw a chart from a table"), ago("slides", "Make a set of slides"), ago("tidy-imports", "Sort and clean a file's imports"),
];
const PLACE = { folder: { name: "moss", path: "~/projects/moss" }, branch: "main", computer: { name: "Studio" } };
const coding = (over: Partial<ComposerSlash> = {}): ComposerSlash => ({ ...slashOf(), entries: ENTRIES, recent: ["charts"], ...over });
const PLUGINS = ["Browser", "Calendar", "Issues", "Mochi Maker", "Office", "OpenSky computer use", "PDF", "Pictures", "Tarot", "Weather", "Writer"].map((name) => ({ id: name.startsWith("OpenSky") ? "moss/opensky" : name.toLowerCase(), name, needSignIn: name === "Issues", ...(name === "Tarot" ? { off: true } : {}) }));
const WAITING = [
  { id: "1", text: "Then write the changelog, and keep it to the parts a person would notice", attachments: 0, onSendNow: noop, onTakeBack: noop, onEdit: noop },
  { id: "2", text: "This is how it should look", attachments: 1, onSendNow: noop, onTakeBack: noop },
];
/** The composer as a coding session has it, its menu opened by these keys, or by pressing these buttons and rows. */
function Coding({ keys = [], press = [], ...props }: Partial<ComposerProps> & { initial?: string; keys?: string[]; press?: string[] }) {
  const at = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const field = at.current?.querySelector("textarea");
    for (const [i, key] of keys.entries()) setTimeout(() => { field?.setSelectionRange(field.value.length, field.value.length); field?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); }, 30 * (i + 1));
    for (const [i, name] of press.entries()) setTimeout(() => { [...(at.current?.querySelectorAll<HTMLElement>("button") ?? [])].find((b) => b.getAttribute("aria-label") === name || b.querySelector(".cl-menu__label")?.textContent === name || (b.matches(".cl-composer__context-list") && b.children[1]?.textContent === name))?.click(); }, 60 * (i + 1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <div ref={at}><Demo botName="Fix the tabs" place={PLACE} context={{ used: 0.34, tokens: 340_000, limit: 1_000_000 }} plugins={{ list: PLUGINS, onOpen: noop, onSwitch: noop }} onAddFolder={noop} slash={coding()} {...props} /></div>;
}

const PLACES = [1_000_000, 700_000, 500_000, 400_000, 300_000].map((limit) => ({ limit, room: 33_000 }));
/** A coding session's context of so many tokens: what its agent sends each time, and the messages. */
const contextOf = (tokens: number, size: number | null = 700_000): ComposerContext => {
  const parts = { mcpTools: 22_500, systemTools: 18_600, memoryFiles: 3_400, skills: 2_000, systemPrompt: 3_100, agents: 1_100, mcpInstructions: 0 };
  const limit = size ?? 1_000_000;
  return {
    used: tokens / limit, tokens, limit, room: size === null ? 80_000 : 33_000, measured: true, at: Date.now() - 300_000,
    compactAt: { size, sizes: PLACES, onChange: noop }, onCompact: noop, leads: { memoryFiles: noop, skills: noop, agents: noop },
    fill: {
      parts: { ...parts, messages: Math.max(0, tokens - Object.values(parts).reduce((a, b) => a + b, 0)) }, deferred: { mcpTools: 466_200, systemTools: 17_800 },
      items: {
        mcpTools: [{ server: "issues", name: "search", tokens: 9_800 }, { server: "calendar", name: "events", tokens: 7_200 }, { server: "moss", name: "ListEnvironments", tokens: 5_500 }],
        memoryFiles: [{ name: "~/projects/moss/AGENTS.md", tokens: 2_600 }, { name: "~/.moss/AGENTS.md", tokens: 800 }],
        agents: [{ name: "reviewer", tokens: 700 }, { name: "explorer", tokens: 400 }], skills: [{ name: "release-notes", tokens: 1_200 }, { name: "charts", tokens: 800 }],
        deferredMcpTools: [{ server: "design", name: "read-frame-and-its-measures-with-every-token-it-uses", tokens: 4_100 }],
      },
    },
  };
};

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

const talkNow = (more: Partial<ComposerTalkNow>): ComposerTalkNow => ({ since: 0, now: 134_000, onEnd: noop, onMicrophone: noop, onHush: noop, onAway: noop, ...more });
const TALKS = [
  talkNow({ phase: "starting", now: 0 }),
  talkNow({ phase: "listening", words: { who: "person", text: "Can you split the panel host from the panels" } }),
  talkNow({ phase: "thinking", words: { who: "person", text: "Can you split the panel host from the panels, and give each panel its own spot?" } }),
  talkNow({ phase: "speaking", words: { who: "voice", text: "Done. The host now holds at most two views, one above the other, and each panel is a plugin of its own. The tests pass; shall I go on with the title bar?" } }),
  talkNow({ phase: "listening", muted: true }),
  talkNow({ phase: "listening", why: "That didn't reach the session. Say it again." }),
];
const TALKS_ELSE = [
  talkNow({ with: { name: "Split the panel host", onGo: noop }, phase: "listening" }),
  talkNow({ phase: "starting", now: 0, movedFrom: "Relay retries" }),
  talkNow({ onMicrophone: undefined, onHush: undefined }),
  talkNow({ phase: "over", why: "Fish Audio didn't take your key.", onSettings: noop }),
  talkNow({ phase: "over", costUsd: 0.12 }),
];

/** A voice plugin's wave, in the look MOSS Voice gives it. */
const WAVE = (on = false) => <button type="button" className="cl-composer__icon-button" {...(on ? { style: { background: "color-mix(in srgb, var(--cl-person, currentColor) 18%, transparent)" } } : {})} aria-label={on ? "End the talk" : "Talk with the agent"}><MossIcon name="waveform" size={18} /></button>;

/** The composer at the bottom of a frame, where it lives. */
function Bottom({ children }: { children: ReactNode }) {
  return <div style={{ display: "flex", flexDirection: "column", justifyContent: "flex-end", height: "100%" }}>{children}</div>;
}

const many: ComposerAttachment[] = Array.from({ length: 21 }, (_, i) => ({ id: `m${i}`, kind: "file", name: `scan-${i + 1}.pdf` }));

const MIC = <button type="button" className="cl-composer__icon-button" aria-label="Hold to talk" title="Hold to talk"><IconMic /></button>;

export const stories: Story[] = [
  { id: "composer/empty", title: "Empty", render: () => <Demo /> },
  {
    id: "composer/microphone",
    title: "Nothing typed: the microphone alone",
    notes: "A voice plugin's button, handed to the composer as its microphone: with nothing to send it stands alone, and the first word or picture brings Send beside it.",
    render: () => (
      <Demo
        mic={MIC}
      />
    ),
  },
  {
    id: "composer/draft",
    title: "A draft over several lines",
    render: () => <Demo initial={"Can you look at the pill?\nThe badge overlaps the notch on the 14-inch screen,\nand the Usage tab still shows yesterday."} />,
  },
  {
    id: "composer/focused",
    title: "The field focused",
    notes: "A text field shows its caret and no rectangle; the box around it makes its own 1 px edge a little stronger.",
    render: () => (
      <div style={{ display: "contents" }} data-act={JSON.stringify({ kind: "focus", target: ".cl-composer__field" })}>
        <Demo initial="Can you look at the pill?" />
      </div>
    ),
  },
  { id: "composer/attachments", title: "Images and a file attached", render: () => <Demo initial="Which of these reads better?" attachments={ATTACHMENTS} /> },
  { id: "composer/page-part", title: "A part of a page the person pointed at", render: () => <Demo initial="Make this the accent colour" attachments={[{ id: "part", kind: "image", name: "Button \u201cSign up\u201d", place: "localhost:3000", previewUrl: PART_PICTURE }]} /> },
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
    id: "composer/many-agents",
    height: 620,
    title: "Many agents",
    notes: "The switch at the foot of the model's menu, on: the row under the box says so beside the effort.",
    render: () => (
      <Bottom>
        <Demo initialMenu="model" many={{ on: true, atOnce: 6, onSwitch: noop }} model={{ model: "anthropic/claude-opus-5-6", effort: "high", models: CURRENT_MODELS, efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium", onChange: noop }} />
      </Bottom>
    ),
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
    height: 560,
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
    height: 620,
    title: "Picking the approval level",
    notes: "Plan first, where the session's agent has that mode, then MOSS's five levels (spec §9.1) on Studio, ask-when-risky the default; MOSS asks before Fully automatic.",
    render: () => (
      <Bottom>
        <Demo level={{ ...LEVEL, levels: [PLAN_LEVEL, ...MOSS_LEVELS] }} initialMenu="level" />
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
    id: "composer/no-branch",
    title: "Where the session works, on no branch",
    notes: "The folder stands on a commit alone: the branch's place says so, and a press makes a branch from there or switches to one.",
    render: () => (
      <Bottom>
        <Demo place={{ folder: { name: "web-app", path: "home/Studio/work/web-app" }, computer: { name: "Studio" } }} branches={{ read: async () => [{ name: "main" }], onSwitch: noop, onCopy: noop }} />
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
    title: "A / opens the menu",
    notes: "The skills used last, the session's settings with what is set, and the way to every command. The box says it filters.",
    height: 560,
    render: () => <Bottom><Coding initial="/" /></Bottom>,
  },
  {
    id: "composer/slash-commands",
    title: "All commands, beside it, and the marked one's sentence",
    notes: "The list goes soft where it has more. Two of one name say whose each is; what the agent brings always does.",
    height: 560,
    render: () => <Bottom><Coding initial="/" keys={["ArrowUp", "ArrowRight", ...Array.from({ length: 9 }, () => "ArrowDown")]} /></Bottom>,
  },
  {
    id: "composer/slash-model",
    title: "A setting's choices beside it",
    height: 560,
    render: () => <Bottom><Coding initial="/" keys={[...Array.from({ length: 5 }, () => "ArrowDown"), "ArrowRight"]} /></Bottom>,
  },
  {
    id: "composer/slash-filtered",
    title: "Typing narrows skills, settings and commands at once",
    height: 420,
    render: () => <Bottom><Coding initial="/co" /></Bottom>,
  },
  {
    id: "composer/slash-narrow",
    title: "The menus where the page is narrow",
    notes: "The second menu lies over the end of the first, and the sentence stands as its last line.",
    width: 460,
    height: 560,
    render: () => <Bottom><Coding initial="/" keys={["ArrowUp", "ArrowRight", "ArrowDown"]} /></Bottom>,
  },
  {
    id: "composer/waiting",
    title: "Messages that wait for the turn's end",
    notes: "Over the box, each sent now, changed or taken back.",
    height: 220,
    render: () => <Bottom><Coding initial="Also run the slow tests" running whileRunning="joins" waiting={WAITING} /></Bottom>,
  },
  {
    id: "composer/plugins-menu",
    title: "The + menu's plugins",
    notes: "A search, each with its picture and a switch for this session, and the way to all of them. One that waits for its sign-in says so.",
    height: 520,
    render: () => <Bottom><Coding hint="commands" mac mic={MIC} takesFiles press={["Add", "Plugins"]} /></Bottom>,
  },
  {
    id: "composer/plan-note",
    title: "The plan of the session's agent runs out early",
    notes: "Over the box and over the messages that wait. A press opens Usage, the cross puts it away until the next period or a clearly worse state.",
    height: 220,
    render: () => <Bottom><Coding hint="commands" mac mic={MIC} running whileRunning="joins" planNote={{ note: { state: "near", window: "weekly", used: 92, resetsAt: Date.UTC(2026, 11, 29, 18) }, onOpen: noop, onAway: noop }} waiting={WAITING.slice(0, 1)} /></Bottom>,
  },
  {
    id: "composer/closing-card",
    title: "What an agent leaves as its turn ends",
    notes: "Where things stand, its question, and the answers it offers: the first in black with its key. A press sends the answer as the person's message; the cross puts the card away.",
    height: 260,
    render: () => <Bottom><Coding hint="commands" mac mic={MIC} closing={{ card: { recap: "All twelve walks have a map and a route card, and the proof prints cleanly. The index is still empty.", ask: "Group the index by distance?", actions: ["Group by distance", "By starting point"] }, busy: false, onAnswer: noop, onAway: noop }} /></Bottom>,
  },
  {
    id: "composer/closing-card-narrow",
    title: "The same beside a wide panel, in Japanese, with four answers",
    notes: "The words and the answers wrap; nothing is cut and the cross keeps its corner.",
    width: 420,
    height: 350,
    render: () => <Bottom><Coding hint="commands" mac mic={MIC} closing={{ card: { recap: "十二のコースすべてに地図とルートカードができ、試し刷りも問題ありません。索引はまだ空のままです。", ask: "索引は距離順にまとめますか？", actions: ["距離順にまとめる", "出発地点ごとにまとめる", "索引なしで印刷する", "あとで決める"] }, busy: false, onAnswer: noop, onAway: noop }} /></Bottom>,
  },
  {
    id: "composer/closing-card-recap",
    title: "The same with nothing to decide",
    notes: "The recap alone, with its cross.",
    height: 200,
    render: () => <Bottom><Coding hint="commands" mac mic={MIC} closing={{ card: { recap: "The index is grouped by distance and the guide is ready to print." }, busy: false, onAnswer: noop, onAway: noop }} /></Bottom>,
  },
  {
    id: "composer/talk-button",
    title: "A talk can be opened",
    notes: "The wave beside the microphone, as in the look reference's picture 169.",
    height: 220,
    render: () => <Bottom><Coding hint="commands" mac mic={MIC} running whileRunning="joins" wave={WAVE()} /></Bottom>,
  },
  {
    id: "composer/talk",
    title: "A talk with this session, one under the other as it goes",
    notes: "Starting; the person speaks; the agent works; its answer is spoken (the speaker stops it); the microphone off; a message the session didn't take. End ends it in each, and so does the wave in the box. Typing goes on as before.",
    height: 860,
    render: () => (
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {TALKS.map((now, i) => <Coding key={i} hint="commands" mac mic={MIC} running={now.phase === "thinking" || now.phase === "speaking"} whileRunning="joins" wave={WAVE(true)} talk={now} />)}
      </div>
    ),
  },
  {
    id: "composer/talk-else",
    title: "A talk with another session, one without word from the voice, and its ends",
    notes: "In every other session the line says with whom, and ends it too; just moved here by a press on the wave; what the app knows alone (no word from the voice plugin); ended by itself with why, and the way to Settings; ended, with what the voices cost.",
    height: 770,
    render: () => (
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {TALKS_ELSE.map((now, i) => <Coding key={i} hint="commands" mac mic={MIC} wave={WAVE(now.phase !== "over" && now.with === undefined)} talk={now} />)}
      </div>
    ),
  },
  {
    id: "composer/waits-only",
    title: "An agent that takes nothing while it works",
    render: () => <Bottom><Coding initial="Also run the slow tests" running whileRunning="waits" /></Bottom>,
  },
  {
    id: "composer/hint-queue",
    title: "While the agent works, nothing typed: the key that queues, the microphone and Stop",
    render: () => <Bottom><Coding running whileRunning="joins" hint="queue" mac mic={MIC} level={{ ...LEVEL, level: "automatic", follows: "ask-risky" }} /></Bottom>,
  },
  {
    id: "composer/hints",
    title: "The empty box's hints, one at a time as the moment has it",
    notes: "A new session's first; at rest; a context nearly full; while the agent works; an agent that takes nothing while it works, and the keys of another computer.",
    height: 560,
    render: () => (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <Coding hint="commands" mac mic={MIC} />
        <Coding hint="attach" mac mic={MIC} />
        <Coding hint="rewind" mac mic={MIC} />
        <Coding hint="compact" mac mic={MIC} context={{ used: 0.93, tokens: 930_000, limit: 1_000_000 }} />
        <Coding hint="btw" running whileRunning="joins" mac mic={MIC} />
        <Coding hint="queue" running whileRunning="joins" mac={false} mic={MIC} />
      </div>
    ),
  },
  {
    id: "composer/slash-rewind",
    title: "Before the files go back: what that does to each",
    notes: "Asked over the box after a message is picked under /rewind, in the permission card's shape. Nothing changes before the yes.",
    height: 560,
    render: () => <Bottom><Coding slash={coding({ goBack: { to: "Rename the panel's tabs", busy: false, total: 4, after: 1, large: ["assets/intro.mov"], largeTotal: 1, onGo: noop, onLeave: noop, files: [
      { path: "src/panel/Tabs.tsx", what: "changes", added: 12, removed: 48 }, { path: "src/panel/tab-names.ts", what: "goes", added: 0, removed: 31 },
      { path: "src/panel/titles.ts", what: "comes-back", added: 22, removed: 0 }, { path: "docs/panel.md", what: "changes", added: 3, removed: 5, after: true },
    ] } })} /></Bottom>,
  },
  {
    id: "composer/slash-folders",
    title: "/add-dir where the session runs on another environment: that one's folders",
    height: 420,
    render: () => <Bottom><Coding place={{ ...PLACE, computer: { name: "Laptop" } }} slash={coding({ folders: { environment: "Laptop", word: "", onWord: noop, onClose: noop,
      recent: [{ name: "web-app", branch: "main", onAdd: noop }, { name: "site", onAdd: noop }],
      inside: ["code", "Desktop", "Documents", "notes"].map((name) => ({ name, onOpen: noop })) } })} /></Bottom>,
  },
  {
    id: "composer/slash-context",
    title: "/context: nearly full, and with what",
    notes: "As in the owner's picture 173: against the size chosen, the parts by size, what is only loaded when needed, the lists, and the way to make it short, which stays in view.",
    height: 860,
    render: () => <Bottom><Coding initial="/context" keys={["Enter"]} context={contextOf(650_500)} /></Bottom>,
  },
  {
    id: "composer/context-sizes",
    title: "The sizes to choose from",
    notes: "Picture 175: over the card, the chosen one on a lighter row with the tick; the agent works.",
    height: 860,
    render: () => <Bottom><Coding running whileRunning="joins" initial="/context" keys={["Enter"]} press={["Auto-compact at 700K"]} context={{ ...contextOf(231_100), running: true, at: Date.now() }} /></Bottom>,
  },
  {
    id: "composer/context-first",
    title: "Before a session's first answer",
    notes: "Nothing is counted yet: the size can be chosen, and there is nothing to make short.",
    height: 420,
    render: () => <Bottom><Coding initial="/context" keys={["Enter"]} context={{ used: 0, limit: 1_000_000, compactAt: contextOf(0, null).compactAt! }} /></Bottom>,
  },
  {
    id: "composer/context-names",
    title: "Nearly empty, one list opened",
    height: 860,
    render: () => <Bottom><Coding initial="/context" keys={["Enter"]} press={["MCP tools"]} context={contextOf(61_400, null)} /></Bottom>,
  },
  {
    id: "composer/context-compacting",
    title: "While it is made short",
    height: 860,
    render: () => <Bottom><Coding initial="/context" keys={["Enter"]} context={{ ...contextOf(650_500), compacting: "now" }} /></Bottom>,
  },
  {
    id: "composer/context-compacted",
    title: "Once it was: about how much, until the next turn counts it",
    height: 860,
    render: () => <Bottom><Coding initial="/context" keys={["Enter"]} context={{ ...contextOf(58_900), measured: false, compactedAt: Date.now() }} /></Bottom>,
  },
  {
    id: "composer/context-low",
    title: "In a low window, and an agent that says less",
    notes: "The card scrolls inside itself and its button stays; Codex says how much, and nothing of what.",
    height: 900,
    render: () => (
      <div style={{ display: "flex", flexDirection: "column", height: "100%", gap: 12 }}>
        <div style={{ position: "relative", flex: "none", height: 440, display: "flex", flexDirection: "column", justifyContent: "flex-end", "--cl-context-height": "340px" } as CSSProperties}><Coding initial="/context" keys={["Enter"]} context={contextOf(650_500)} /></div>
        <Bottom><Coding initial="/context" keys={["Enter"]} context={{ used: 0.36, tokens: 98_000, limit: 272_000 }} /></Bottom>
      </div>
    ),
  },
  {
    id: "composer/slash-points",
    title: "/rewind lists the messages the files can go back to",
    height: 420,
    render: () => <Bottom><Coding initial="/rewind " slash={coding({ entries: ENTRIES.map((e) => (e.id !== "rewind" ? e : { ...e, choices: () => [{ rows: [
      { key: "p4", label: "Now the same for the side panel", about: "Now the same for the side panel", value: "16:52", pick: noop }, { key: "p3", label: "Before you went back", value: "16:40", pick: noop },
      { key: "p2", label: "Rename the panel's tabs", value: "16:21", pick: noop }, { key: "p1", label: "Look at how the tabs are named", value: "Dec 22", pick: noop },
    ] }] })) })} /></Bottom>,
  },
  {
    id: "composer/fade-result",
    title: "A long command result and a short refusal",
    render: () => <Bottom>
      <Demo slash={slashOf({ name: "notes", text: "The following pages have updated examples. ".repeat(9), refused: false })} />
      <Demo slash={slashOf({ name: "notes", text: "No folder selected.", refused: true })} />
    </Bottom>,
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
