// The desktop coding-session extension. This module has no React dependency so
// the prompt and the window can share a single source of names and signatures.
import { createLibrary, defineComponent } from "@openuidev/lang-core";
import { z } from "zod/v4";
import { bindable, BLOCKS, Card, COMPONENTS, Form, FormControl, GROUPS, Option, ROOT, Stack, visualAnswersPrompt } from "../catalog";

function part<T extends z.ZodRawShape>(name: string, description: string, shape: T) {
  return defineComponent({ name, description, props: z.object(shape), component: null });
}
const text = z.string();
const number = z.number();
const strings = z.array(text);
const opt = text.optional();
const name = text;
const value = () => bindable(text.optional());
const options = z.array(Option.ref);
const Segments = part("Segments", "One choice in a compact row.", { name, options, value: value() });
const Toggle = part("Toggle", "Local switch.", { name, value: bindable(z.boolean().optional()) });
const DatePicker = part("DatePicker", "Calendar day, YYYY-MM-DD.", { name, value: value() });
const Suggest = part("Suggest", "Search with free text and suggestions.", { name, suggestions: strings, value: value() });
const controls = [Segments, Toggle, DatePicker, Suggest];
const fields = [Segments.ref, Toggle.ref, DatePicker.ref, Suggest.ref] as const;
const field = defineComponent({
  ...FormControl, props: FormControl.props.extend({ input: z.union([...FormControl.props.shape.input.options, ...fields]) }),
});
const form = defineComponent({ ...Form, props: Form.props.extend({ fields: z.array(field.ref) }) });
const layout = [
  part("Badge", "Short status in words.", { label: text }),
  part("Help", "Expandable explanation.", { label: text, detail: text }),
  part("Checklist", "Local interactive progress.", { steps: strings, done: strings.optional() }),
  part("Copy", "Show and copy exact text.", { text }),
  part("Draft", "Editable local draft. Code can be sent to the agent to run. Email is copy only.", {
    kind: z.enum(["writing", "code", "email"]), title: text, body: text, recipient: opt,
  }),
];
const Item = part("Item", "One option. Use a unique title, group for filtering, optional source.", {
  title: text, summary: text, detail: opt, group: opt, url: opt,
});
const explore = [
  part("Explorer", "Searchable list, selectable plan grid, entity details or swipeable comparisons. Selection stays local.", {
    title: text, items: z.array(Item.ref), mode: z.enum(["list", "grid", "carousel"]).optional(),
  }),
  part("DataTable", "Sortable, searchable data. Use numbers for amounts and put units in headers.", {
    headers: strings, rows: z.array(z.array(z.union([text, number, z.null()]))),
  }),
];
const Point = part("Point", "One coordinate pair. Use null for a missing reading.", { x: number, y: number.nullable().optional(), label: opt });
const Slice = part("Slice", "One amount, null when missing.", { label: text, amount: number.nullable().optional() });
const Question = part("Question", "Answer must match a choice exactly.", { prompt: text, choices: strings, answer: text, explanation: opt, hint: opt });
const Flashcard = part("Flashcard", "Prompt and answer.", { front: text, back: text });
const Step = part("Step", "Flow node with unique title and optional destination titles.", { title: text, detail: text, next: strings.optional() });
const learning = [
  part("Plot", "Scatter or connected numeric coordinates. For irregular times use elapsed units and label each date.", {
    title: text, points: z.array(Point.ref), kind: z.enum(["scatter", "line"]).optional(), xLabel: opt, yLabel: opt,
  }),
  part("Breakdown", "Horizontal bars or donut pie chart (nonnegative shares).", { title: text, parts: z.array(Slice.ref), kind: z.enum(["bars", "pie"]) }),
  part("Equation", "Display math in TeX without delimiters.", { tex: text }),
  part("Grapher", "Editable y expressions in x. Use + - * / ^, pi, sin, cos, tan, log, exp, sqrt, abs and parentheses.", { expressions: strings }),
  part("Quiz", "Local multiple choice quiz.", { questions: z.array(Question.ref) }),
  part("Deck", "Flip and review flashcards.", { cards: z.array(Flashcard.ref) }),
  part("Flow", "Interactive flowchart. Start at the first step. Name branches with next, [] for an exit.", { steps: z.array(Step.ref) }),
  part("Trajectory", "Interactive projectile simulation, no drag.", { speed: number, angle: number }),
];
const Picture = part("Picture", "File name of a local Markdown image in this same reply, alternative text and optional public source.", { file: text, alt: text, source: opt });
const media = [
  part("Gallery", "One image, grid or swipeable carousel. Use local Markdown images with full folder-tree paths outside this fence for host previews, or let the person pick local images.", { pictures: z.array(Picture.ref), mode: z.enum(["grid","carousel"]).optional() }),
  part("Entity", "Expandable details, optional link and icon.", { title: text, detail: text, url: opt, icon: z.enum(["place","person","event","package","book","code"]).optional() }),
  part("Pronounce", "Speak a disambiguating phrase using an installed local voice. Include language tag and written cue.", { phrase: text, language: text, cue: text }),
  part("Video", "Local file player with chapter offsets in seconds. External source opens separately.", { title: text, source: opt, seconds: z.array(number).optional(), transcript: opt }),
];
const Pin = part("Pin", "Place with coordinates and optional address or hours.", { title: text, latitude: number, longitude: number, detail: opt, url: opt });
const Reading = part("Reading", "Timestamped status or forecast. Use ISO dates with offsets for tracking scans.", { when: text, status: text, detail: opt });
const origin = { asOf: text, source: opt };
const connected = [
  part("Reservation", "Review restaurant availability for one date and party. Use YYYY-MM-DD. Each Item is a known time with a direct booking page. Changing criteria requires a fresh lookup.", {
    title: text, date: text, party: number, slots: z.array(Item.ref), ...origin,
  }),
  part("Clock", "Compare live local times in IANA zones. Supply an ISO instant with offset for a fixed comparison.", { zones: strings, instant: opt }),
  part("Exchange", "Local two-way currency converter. Rate is target per one base.", { base: text, target: text, rate: number, ...origin }),
  part("Stock", "Quote history with elapsed x, price y and dated point labels. Include exchange and currency.", { title: text, prices: z.array(Point.ref), ...origin }),
  part("Weather", "Observation and separately dated forecast.", { place: text, now: text, forecast: z.array(Reading.ref), ...origin }),
  part("Scoreboard", "Use reported state, including scheduled or suspended. Omit unknown scores.", { home: text, away: text, status: text, asOf: text, homeScore: number.optional(), awayScore: number.optional(), source: opt }),
  part("Tracking", "Flight or package timeline. Include destination day and zone. Never infer landing or delivery.", { kind: z.enum(["flight","package"]), title: text, updates: z.array(Reading.ref), ...origin }),
  part("Places", "Selectable location map without street tiles. Supply known coordinates only.", { pins: z.array(Pin.ref), ...origin }),
  part("Route", "Route options, one Item per mode with verified legs in detail. Mark gaps and omit incomplete totals.", { title: text, routes: z.array(Item.ref), ...origin }),
  part("Offers", "Public comparisons. Include availability, price basis, fees and occurrence or variant in each Item. Use direct links for final decisions.", {
    kind: z.enum(["flights", "shopping", "restaurants", "events"]), title: text, items: z.array(Item.ref), ...origin,
  }),
];
const groups = { connected, media, learning, "Additional fields": controls, "Local tools": layout, "Discovery": explore };
const data = [Pin, Reading, Picture, Point, Slice, Question, Flashcard, Step, Item];
const extra = Object.values(groups).flat();
const refs = extra.map(c => c.ref);
const children = z.array(z.union([...BLOCKS, ...refs]));
const stack = defineComponent({ ...Stack, props: Stack.props.extend({ children }) });
const card = defineComponent({ ...Card, description: "Root of the reply, integrated into the transcript.", props: Card.props.extend({
  children: z.array(z.union([...BLOCKS, Stack.ref, ...refs])),
}) });
export const codeComponents = [...COMPONENTS.filter(c => c !== Card && c !== Stack && c !== FormControl && c !== Form), card, stack, field, form, ...extra, ...data];
export const codeGroups = [...GROUPS, ...Object.entries({ ...groups, "Data entries": data }).map(([name, list]) => ({ name, components: list.map(c => c.name) }))];
export const codeCatalog = createLibrary({ components: codeComponents, componentGroups: codeGroups, root: ROOT, id: "moss-code-replies" });
export function codePrompt() {
  return visualAnswersPrompt({}, codeCatalog) + `

## Coding session replies
Use bound Slider or Input values with Stat, Plot or Breakdown for calculators, simulations and dashboards. Use Explorer for local search and selection, Flow for branching diagrams, Draft for editable text. Local changes last while mounted. Only ordinary buttons, forms and explicit requests like Ask to run or Ask for update send a turn. Never treat a selection as approval or execute code from a widget directly.

When the person should run a shell command themselves, write it as one line in a fenced block of its own marked sh: they can run it there with one press, in a terminal beside this session that you can then read.

For current information use available web tools first. Use only the original provider's public pages for the snapshot you write. When the person has added their own key for a source in Settings, that widget's Refresh button fetches live data from the key's provider here instead of asking you; the snapshot itself still comes from public pages. Give the source URL and observation time with zone. These are snapshots, except Clock. On update get new data for that same entity. Never invent results, prices, hours, scores or availability. If unavailable, explain what is missing and offer a direct source link. Never put credentials or private tracking links in a reply. Purchases, reservations and tickets finish at the source. Never claim that a draft was sent or a booking completed.

Example:
root = Card([graph, check])
graph = Grapher(["x^2", "2*x+3"])
check = Quiz([Question("Where do the curves intersect?", ["x = -1 and 3", "x = 0"], "x = -1 and 3", "Factor x^2 - 2x - 3.")])`;
}
