// What a bot may draw inside its reply: MOSS's OpenUI Lang component library, as data (OpenUI Lang is Thesys's open
// language for generative UI, https://github.com/thesysdev/openui, MIT; its syntax is used as it is, never changed).
//
// This file holds no React: each component's name, description and Zod props schema, defined through lang-core's own
// `defineComponent` and `createLibrary`, so the engine can build the catalogue text for a bot's instructions from it
// (`visualAnswersPrompt`, through lang-core's `generateSystemPrompt`) without loading the view. The view (`library.tsx`)
// gives each of these the same schema and a renderer; a test holds the two to the same names.
//
// In a reply, a program is a fenced block tagged `openui-lang` (OpenUI's own tag: lang-core's prompt writes it, and its
// chat UI looks for it); the text around it is ordinary Markdown. One block is one program with its own state.
import { action, createLibrary, defineComponent, generateSystemPrompt, markReactive, type SystemPromptOptions } from "@openuidev/lang-core";
import { z } from "zod/v4";
import { COLOUR_NAMES } from "./palette";

/** The fence tag a reply's OpenUI Lang block carries, as OpenUI's own prompt and chat UI write it. */
export const FENCE_TAG = "openui-lang";

/** A prop a `$variable` can bind both ways (OpenUI's `reactive`, from lang-core's own marker). */
export function bindable<T extends z.ZodType>(schema: T): T {
  markReactive(schema);
  return schema;
}

const none = null;

/** The `color` a card, a series, a figure or a button may name: one of the bots' ten face colours, by name (never a hex). */
const Colour = z.enum(COLOUR_NAMES);

/** What every `color` description says: the names, and when to use one. */
const COLOUR_USE = `Names: ${COLOUR_NAMES.join(", ")}. Use one only when colour carries meaning; left out, the default stands.`;

/** The inline Markdown the texts of a card take. */
const INLINE = "inline Markdown: bold, italic, code, links";

// ─── Content ────────────────────────────────────────────────────────────────

export const TextContent = defineComponent({
  name: "TextContent",
  description: `A paragraph of text; it takes ${INLINE} (no headings, lists or code blocks).`,
  props: z.object({
    text: z.string(),
    size: z.enum(["small", "default", "large"]).optional(),
  }),
  component: none,
});

export const CardHeader = defineComponent({
  name: "CardHeader",
  description: "A card's title, with an optional line under it.",
  props: z.object({
    title: z.string(),
    subtitle: z.string().optional(),
  }),
  component: none,
});

export const Callout = defineComponent({
  name: "Callout",
  description: `A short highlighted note; title and description take ${INLINE}. Its variant gives its meaning.`,
  props: z.object({
    title: z.string(),
    description: z.string().optional(),
    variant: z.enum(["info", "success", "warning", "error"]).optional(),
  }),
  component: none,
});

export const Stat = defineComponent({
  name: "Stat",
  description: `One figure with its label, e.g. a total or a result. color sets the figure's colour (the card's accent when left out). ${COLOUR_USE}`,
  props: z.object({
    label: z.string(),
    value: z.union([z.string(), z.number()]),
    color: Colour.optional(),
  }),
  component: none,
});

export const Separator = defineComponent({
  name: "Separator",
  description: "A thin line between sections.",
  props: z.object({}),
  component: none,
});

export const ListItem = defineComponent({
  name: "ListItem",
  description: `One row of a List; title and subtitle take ${INLINE} (links show as plain text in a pressable row); with an action it is pressable.`,
  props: z.object({
    title: z.string(),
    subtitle: z.string().optional(),
    action: action().optional(),
  }),
  component: none,
});

export const List = defineComponent({
  name: "List",
  description: "A list of rows.",
  props: z.object({
    items: z.array(ListItem.ref),
    ordered: z.boolean().optional(),
  }),
  component: none,
});

export const Table = defineComponent({
  name: "Table",
  description: `A table: column headers, then rows of cells in the same order; text cells take ${INLINE}.`,
  props: z.object({
    headers: z.array(z.string()),
    rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))),
  }),
  component: none,
});

// ─── Charts ─────────────────────────────────────────────────────────────────

export const Series = defineComponent({
  name: "Series",
  description: `One named row of numbers for a chart, one per label. color sets this series' colour; without it the first series wears the card's accent and the rest take the next colours in a fixed order. ${COLOUR_USE}`,
  props: z.object({
    name: z.string(),
    values: z.array(z.number()),
    color: Colour.optional(),
  }),
  component: none,
});

export const BarChart = defineComponent({
  name: "BarChart",
  description: "Bars per label; several series sit side by side.",
  props: z.object({
    labels: z.array(z.string()),
    series: z.array(Series.ref),
    title: z.string().optional(),
  }),
  component: none,
});

export const LineChart = defineComponent({
  name: "LineChart",
  description: "Lines across the labels, one per series.",
  props: z.object({
    labels: z.array(z.string()),
    series: z.array(Series.ref),
    title: z.string().optional(),
  }),
  component: none,
});

// ─── Actions and forms ──────────────────────────────────────────────────────

export const Button = defineComponent({
  name: "Button",
  description: `A button. Pressing it sends its label as the person's message unless its action says otherwise. color fills a primary button and outlines a secondary one (the card's accent when left out). ${COLOUR_USE}`,
  props: z.object({
    label: z.string(),
    action: action().optional(),
    variant: z.enum(["primary", "secondary"]).optional(),
    color: Colour.optional(),
  }),
  component: none,
});

export const Buttons = defineComponent({
  name: "Buttons",
  description: "A row of buttons.",
  props: z.object({
    buttons: z.array(Button.ref),
  }),
  component: none,
});

export const Option = defineComponent({
  name: "Option",
  description: "A choice for Select, RadioGroup or CheckBoxGroup.",
  props: z.object({
    value: z.string(),
    label: z.string(),
  }),
  component: none,
});

export const Input = defineComponent({
  name: "Input",
  description: "A one-line text field; type number keeps a number, for sums.",
  props: z.object({
    name: z.string(),
    placeholder: z.string().optional(),
    type: z.enum(["text", "email", "number"]).optional(),
    value: bindable(z.union([z.string(), z.number()]).optional()),
  }),
  component: none,
});

export const TextArea = defineComponent({
  name: "TextArea",
  description: "A text field of several lines.",
  props: z.object({
    name: z.string(),
    placeholder: z.string().optional(),
    value: bindable(z.string().optional()),
  }),
  component: none,
});

export const Select = defineComponent({
  name: "Select",
  description: "A drop-down of options.",
  props: z.object({
    name: z.string(),
    options: z.array(Option.ref),
    placeholder: z.string().optional(),
    value: bindable(z.string().optional()),
  }),
  component: none,
});

export const RadioGroup = defineComponent({
  name: "RadioGroup",
  description: "Options of which one is picked.",
  props: z.object({
    name: z.string(),
    options: z.array(Option.ref),
    value: bindable(z.string().optional()),
  }),
  component: none,
});

export const CheckBoxGroup = defineComponent({
  name: "CheckBoxGroup",
  description: "Options of which any number are ticked.",
  props: z.object({
    name: z.string(),
    options: z.array(Option.ref),
    value: bindable(z.array(z.string()).optional()),
  }),
  component: none,
});

export const Slider = defineComponent({
  name: "Slider",
  description: "A number picked on a scale, for sums.",
  props: z.object({
    name: z.string(),
    min: z.number(),
    max: z.number(),
    step: z.number().optional(),
    value: bindable(z.number().optional()),
  }),
  component: none,
});

export const FormControl = defineComponent({
  name: "FormControl",
  description: "A labelled field of a Form.",
  props: z.object({
    label: z.string(),
    input: z.union([Input.ref, TextArea.ref, Select.ref, RadioGroup.ref, CheckBoxGroup.ref, Slider.ref]),
    hint: z.string().optional(),
  }),
  component: none,
});

export const Form = defineComponent({
  name: "Form",
  description: "Fields and the buttons that send them: a press sends each field as a 'Label: value' line.",
  props: z.object({
    name: z.string(),
    fields: z.array(FormControl.ref),
    buttons: Buttons.ref,
  }),
  component: none,
});

// ─── Layout ─────────────────────────────────────────────────────────────────

/** What a card or a stack may hold. */
export const BLOCKS = [
  CardHeader.ref,
  TextContent.ref,
  Callout.ref,
  Stat.ref,
  Separator.ref,
  List.ref,
  Table.ref,
  BarChart.ref,
  LineChart.ref,
  Buttons.ref,
  Button.ref,
  Form.ref,
  FormControl.ref,
  Input.ref,
  Slider.ref,
] as const;

export const Stack = defineComponent({
  name: "Stack",
  description: "Lays its children out in a row or a column.",
  props: z.object({
    children: z.array(z.union(BLOCKS)),
    direction: z.enum(["row", "column"]).optional(),
  }),
  component: none,
});

export const Card = defineComponent({
  name: "Card",
  description: `The box everything sits in: the root of every program. color sets the whole card's accent (its first chart series, primary buttons and figures). ${COLOUR_USE}`,
  props: z.object({
    children: z.array(z.union([...BLOCKS, Stack.ref])),
    color: Colour.optional(),
  }),
  component: none,
});

/** Every component, in the order the catalogue lists them. */
export const COMPONENTS = [
  Card,
  CardHeader,
  TextContent,
  Callout,
  Stat,
  Separator,
  Stack,
  List,
  ListItem,
  Table,
  BarChart,
  LineChart,
  Series,
  Button,
  Buttons,
  Form,
  FormControl,
  Input,
  TextArea,
  Select,
  RadioGroup,
  CheckBoxGroup,
  Option,
  Slider,
] as const;

/** The program's entry component (`root = Card([...])`). */
export const ROOT = "Card";

export const GROUPS = [
  { name: "Layout and text", components: ["Card", "CardHeader", "TextContent", "Callout", "Stat", "Separator", "Stack"] },
  { name: "Lists, tables and charts", components: ["List", "ListItem", "Table", "BarChart", "LineChart", "Series"] },
  { name: "Buttons and forms", components: ["Button", "Buttons", "Form", "FormControl", "Input", "TextArea", "Select", "RadioGroup", "CheckBoxGroup", "Option", "Slider"] },
];

/** The library as data: what the prompt and the parser read (`toSpec()`, `toJSONSchema()`). */
export const catalog = createLibrary({ components: [...COMPONENTS], componentGroups: GROUPS, root: ROOT, id: "moss-visual-answers" });

// ─── The catalogue text for a bot's instructions ────────────────────────────

const PREAMBLE = `You can draw small pieces of interface inside your reply: buttons, cards, lists, tables, forms and charts, written in openui-lang, a declarative UI language. Write your reply in Markdown as usual; where a piece of interface helps (a choice to pick, a form to fill, figures to compare), put an openui-lang program in its own fenced block tagged openui-lang, with text before or after it as you like:

\`\`\`openui-lang
root = Card([title, choice])
title = CardHeader("Which day suits you?")
choice = Buttons([Button("Monday"), Button("Tuesday")])
\`\`\`

Each block is a whole program of its own. A press on a button is sent to you as the person's next message: the button's label, or, for a form, one "Label: value" line per field. Use interface only when it helps; plain text stays the default. Never put HTML or scripts in a block.`;

const RULES = [
  `Fence every program with \`\`\`${FENCE_TAG} and close the fence. Text outside fences is Markdown.`,
  "There are no tools: never write Query() or Mutation().",
  "@ToAssistant and a Button without an action both send the button's label; @OpenUrl opens an http or https link in the person's browser.",
];

const EXAMPLES = [
  `root = Card([header, table, chart])
header = CardHeader("Sales", "Last three months")
table = Table(["Month", "Units"], [["May", 120], ["June", 135], ["July", 160]])
chart = BarChart(["May", "June", "July"], [Series("Units", [120, 135, 160])])`,
  `root = Card([form])
form = Form("booking", [name, size], Buttons([Button("Book", null, "primary")]))
name = FormControl("Name", Input("name", "Your name"))
size = FormControl("Party size", Select("size", [Option("2", "Two"), Option("4", "Four")]))`,
  `$price = 100
$tip = 15
root = Card([price, tip, total])
price = FormControl("Price", Input("price", "0", "number", $price))
tip = FormControl("Tip %", Slider("tip", 0, 30, 1, $tip))
total = Stat("Total", @Round($price * (1 + $tip / 100), 2))`,
];

/** The text a bot's instructions carry when its "visual answers" switch is on: OpenUI's own prompt generation
 *  (`generateSystemPrompt`) over this catalogue, with MOSS's preamble, rules and examples. `$variables`, `@Set` and the
 *  built-in functions are on (sums, a calculator); tools and edit mode are off. Options override MOSS's. */
export function visualAnswersPrompt(options: SystemPromptOptions = {}, source: typeof catalog = catalog): string {
  return generateSystemPrompt({
    library: source.toSpec(),
    promptOptions: {
      preamble: PREAMBLE,
      additionalRules: RULES,
      examples: EXAMPLES,
      bindings: true,
      toolCalls: false,
      builtinFunctions: true,
      ...options,
    },
  });
}
