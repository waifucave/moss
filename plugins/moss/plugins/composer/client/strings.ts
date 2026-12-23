// Every string the composer shows, in one place, for the move to `moss.` keys (plan, F-M3).
export const S = {
  placeholder: (bot: string) => `Message ${bot}`,
  placeholderCommands: "Type / for commands",
  label: (bot: string) => `Message to ${bot}`,
  send: "Send",
  stop: "Stop",
  attach: "Attach files",
  add: "Add",
  addPictures: "Add pictures",
  folder: (name: string) => `Folder: ${name}`,
  environment: (name: string) => `Environment: ${name}`,
  moreModels: "More models",
  findModel: "Find a model",
  effortIntro: "More effort thinks longer and answers better; it also takes longer and uses more of your plan.",
  effortDefault: "Default",
  remove: (name: string) => `Remove ${name}`,
  model: (label: string) => `Model: ${label}`,
  modelMenu: "Model and effort",
  option: (name: string, value: string) => (value === "" ? name : `${name}: ${value}`),
  optionFallback: (id: string) => `Option ${id}`,
  optionRefused: "That option wasn't changed.",
  optionMenu: (name: string) => name,
  modelFrom: (plugin: string) => `from ${plugin}`,
  /** The pill's label for an agent session started on the agent's own default (it has no model of its own yet). */
  defaultModel: "Default model",
  allModels: (n: number) => `Show all models (${n} more)`,
  level: (computer: string, label: string, requested?: string) =>
    requested ? `Approval level on ${computer}: ${label}, ${requested} asked for` : `Approval level on ${computer}: ${label}`,
  levelMenu: (computer: string) => `Approval level on ${computer}`,
  levelAsked: (label: string) => `${label} asked for`,
  levelAskedTag: "Asked for",
  levelNote: "A change raises a card for you to answer, and applies only then.",
  attached: (name: string) => `Attached to ${name}`,
  attachedMenu: "Attached environment",
  attachedHere: "This environment",
  attachedAway: "Off",
  attachedNote: "Your agent attaches to another environment when it moves. This list is read-only: you watch, the agent attaches.",
  levels: {
    "read-only": { label: "Read only", detail: "Looks around, never changes anything" },
    // MOSS's words (apps/moss's Settings). A detail the label already says is left empty, and the menu draws none.
    ask: { label: "Ask before every action", detail: "" },
    "ask-risky": { label: "Ask before risky actions", detail: "" },
    "accept-edits": { label: "Ask before risky actions, edits allowed", detail: "Edits files freely, asks for the rest" },
    automatic: { label: "Fully automatic", detail: "Never asks; the fences still hold" },
  } as const,
  effort: "Effort",
  /** The menu section offering a model's faster modes; its first choice is the model at its standard speed. */
  speed: "Speed",
  standardSpeed: "Standard",
  interruptHint: (bot: string) => `Sending now interrupts ${bot}.`,
  asleep: (bot: string, reason: string) => `${bot} is asleep: ${reason}. Your message waits here until it's back.`,
  tooManyAttachments: (max: number) => `A message can carry at most ${max} attachments.`,
  attachPicturesOnly: "Only PNG, JPEG and WebP pictures can be attached here.",
  attachTooManyPictures: "A message can carry at most 4 pictures.",
  attachPictureTooBig: "A picture over 7.5 MB wasn't attached.",
  sendRefusedGesture: "Your message wasn't sent: press Send, or Enter, again.",
  sendRefusedStopped: "MOSS isn't running, so your message wasn't sent. It is still here.",
  sendRefused: "Your message wasn't sent. It is still here.",
  /** What the app puts in front of a sentence the engine gave for a refused send (apps/desktop/src/main/ui/engine-send.ts says the same text). */
  engineSaid: "the engine said: ",
  /** The engine's own sentence for a refused send, with the line that says the message is still in the box ("Your message": after the
   *  engine's sentence a bare "It" would read as the computer it names). */
  sendRefusedBecause: (sentence: string) => `${/[.!?…]$/.test(sentence) ? sentence : `${sentence}.`} Your message is still here.`,
  modelRefused: "The model wasn't changed.",
  dropHere: "Drop files to attach them",
  slashMenu: "Plugin commands",
  slashLoading: "Looking for commands…",
  slashNone: (name: string) => (name === "" ? "No plugin has a command here." : `No command /${name}.`),
  slashNote: "Type its name or pick it with the arrows; Enter runs it with the rest of the line, for that plugin only. Tab completes. Esc sends the line as a message.",
  slashOwn: "This bot's",
  slashResult: (name: string) => `Result of /${name}`,
  slashRefused: (name: string) => `/${name} didn't run`,
  dismiss: "Dismiss",
};

/** What each effort level a provider names means, in one line. */
export const EFFORT_WORDS: Readonly<Record<string, { name: string; detail: string }>> = {
  none: { name: "None", detail: "Answers without thinking first" },
  minimal: { name: "Minimal", detail: "Hardly any thinking, for small clear requests" },
  low: { name: "Low", detail: "Quick, for simple changes" },
  medium: { name: "Medium", detail: "Balances speed and care" },
  high: { name: "High", detail: "Thinks before each step, for harder work" },
  xhigh: { name: "Extra high", detail: "Thinks much longer, for problems with many parts" },
  max: { name: "Max", detail: "All the thinking the model has; slow, and uses far more" },
};
/** An effort level's name: ours for the ones known, the provider's own word with a capital for any other. */
export const effortName = (effort: string): string => EFFORT_WORDS[effort]?.name ?? `${effort.charAt(0).toUpperCase()}${effort.slice(1)}`;
