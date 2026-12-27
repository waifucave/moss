// What a phone can't do of what a person can do at one of their computers, and why (the owner's ruling of 2026-12-23: a phone is one more environment,
// with fewer features; one that is paired answers and starts anything). The one place that says it: a call about the person's things that a phone's
// connection isn't let make (`roles` without `remote`) stands here once with its reason, and no other does (test/abilities.test.ts). So nothing is
// refused to a phone because nobody thought of it.
//
// That the phone is the person's own is another matter: `Lives.paired` (lives.ts), judged at the door from the registry's record of it.
import { LIVES } from "./lives";

export const PHONE_LACKS = {
  terminal: { why: "It shows no terminal.", calls: "terminal.join terminal.runLine terminal.open terminal.write terminal.resize terminal.close" },
  disk: { why: "It takes a file by its place on the disk of the environment it is pressed at. A phone sends the bytes (session.stageFile).", calls: "session.putFile" },
  picture: { why: "It moves a view in a window of that environment's own app. A phone watches and takes over the same page or screen as a live picture (browser.stream, screen.watch).", calls: "browser.tabs browser.open browser.close browser.navigate browser.show browser.hide browser.hold browser.screenshot browser.cdp" },
  page: { why: "It is read by the engine itself, for a connector or a session kept on another environment; no window or phone calls it.", calls: "mcpApp.read" },
  key: { why: "It shows a key, once, to paste at that computer. No key is ever sent to a phone.", calls: "routine.webhookKey" },
  /** One exception by name: a bot's routine, which a paired phone removes too, after asking (the owner, 2026-12-26). */
  forGood: { why: "What is deleted for good is deleted at a computer, on the card that says what goes.", calls: "session.delete bot.delete" },
  program: { why: "It is what a plugin wrote for whoever mends it, read at a computer.", calls: "plugin.logs" },
  /** Nothing about a phone stands against these. This list only gets shorter. */
  later: { why: "The phones have no page for it yet.", calls: "bot.edit bot.remove bot.restore bot.pluginSettings bot.setUserLayer bot.archived bot.home bot.file bot.move.status plugin.get plugin.setScope plugin.setComputers plugin.setOptedOut plugin.settings.get plugin.install plugin.update plugin.pin plugin.auth.signOut plugin.connector.list signins.renewHere models.setDefault main.handOver" },
} as const;
export type PhoneLack = keyof typeof PHONE_LACKS;

const LACKS: ReadonlyMap<string, PhoneLack> = new Map(Object.entries(PHONE_LACKS).flatMap(([lack, l]) => l.calls.split(" ").map((call) => [call, lack as PhoneLack] as const)));
/** The names as they stand above, doubles too. */
export const PHONE_LACKS_NAMES: readonly string[] = Object.values(PHONE_LACKS).flatMap((l) => l.calls.split(" "));

/** Why a phone can't make this call; undefined for one it can make, and for one that is about the asking device alone. */
export const phoneLacks = (method: string): string | undefined => { const l = LACKS.get(method); return l === undefined || LIVES.get(method)?.of === "here" ? undefined : PHONE_LACKS[l].why; };
